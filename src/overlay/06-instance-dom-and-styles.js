  /* ---------- 实例工厂（v61.1）：一个 pane 一套 条/面板/气泡/tooltip/定位循环。
   * slot 0 保留 #zusage-bar/#zusage-tip 兼容 id（泵热更新按它清理），其余实例仅类名。 */
  function spawnInstance(pid, slot) {
    var visInterval = typeof createVisibleInterval === "function" ? createVisibleInterval : setInterval;   // F-01 规则 21：实例内定时器经可见性门控（切片测试无 00 分片工具时回退原生 setInterval）
    /* VERSION 台账（按合入顺序顺延，每行一项；build_overlay.py 构建时自动收敛为同行注释）：
     * v82 统计行锚点深度查找（新会话结构嵌套在 group/assistant-turn 内容列内）→ v83 万/亿单位开关（默认开、仅中文）+ K/M/B 的 B 档
     * → v84 主标签页远端路由（工作台分组唯一主绑定上报 + 迟到载荷守卫，issue #30）→ v85 回答末尾统计行跟随万/亿开关 + tok→token
     * → v86 历史轮 tracker 无记录（窗口滑出/换代/热更）或缺输出字段不再翻成"本轮统计不可用"，加 det 诊断
     * → v87 主叶归属增 last-session 回退（组零证据时唯一远端记录放行，issue #30 复测：单会话主标签页不建组）→ v88 运行态心跳与两处扫描 tick 2s→0.5s（富文本重试 6→24 次等价放大）→ v89 ⚙ 面板更新进度：downloading 阶段文案 + 下载（字节）/安装（校验→安装→同步）双进度条，缺 progress 的旧主进程自动隐藏
     * → v90 主标签页/分栏归属改按本窗会话节点身份（renderer 桥按版本/资产/锚点写 SessionPane 属性，移除 workbench-groups/last-session 共享回退）+ 心跳 0.5s→0.1s（扫描维持 0.5s）→ v91 设置页/权限面板冒条修复（PR #44：inSettingsView 三处派发排除 + anchorCardOf 面板锚点改判）收编收尾：排除标记并集（settings-page testid + content/panel 双 frame）、track 显隐第四处防御
     * → v92 ⚙ 更新区固定显示可复制的重装口令（源码安装无法自动更新时引导用户发给 agent）→ v93 原生上下文按钮（chat-context-usage-trigger）增强：环填充/四档色/右侧百分比镜像状态条上下文格（ctxBandOf 同源），cw 缺失还原原生形态
     * → v94 状态条删除「上下文容量」格（UI+tooltip，该口径由原生按钮增强承载），⚙ 面板同步去掉「上下文」开关，子代理格改始终展示（零值也显示）→ v95 ⚙ 更新区去掉 v92 重装口令提示块（源码清单的仓库来源改由宿主插件管理器直接更新，不再报渠道不一致），更新来源文案增「仓库源码」分支→ v96 套餐额度 chip（默认关）：挂原生上下文按钮左侧（wrapper 内前插，与按钮增强同款双 reapply/还原），数据来自主进程 quota 字段（解密宿主 OAuth 凭据直查 monitor 端点，账号级套餐池口径），会话首个 main_turn 完成前不显示；自绘 tooltip 走 rateTip 独立浮层模式；chip 改多窗分段：每窗一段（中文 5小时/7天，英文 5h/7d）各自按 80/95/100 档位色，分隔符 |；余额类型单段渲染就绪（余额 ¥100.00，阶段 3 数据源接入即用）；去掉环形，容器不着色
     * → v97 子代理速率（T1+T2）：zusage sub 汇总加 rate_avg/每子代理 tps_avg（已完成段加权平均，口径同 _turn_rate），子代理格 tooltip/明细面板展示；Agent 运行期主 chip 附加「子代理运行中 · 估 X t/s」——turn-stats 透传 subagent 行 childSessionId，overlay 据此用同款 zuTryBindStore 绑子代理会话 store 做字符增量估算（运行中请求未入库，DB 无实时数据；150s 采样实锤零 running 行），思考文本不进 rows 时退回纯状态词；工具动词「正在运行子智能体」压成「子代理运行中」（web 同步文案）；同日多槽位化：turn-stats 暴露 runningSubagents 全集（并行时 rowId 前 8 个），每子代理独立绑定/2s 节流，主 chip 显示合计速率（并行 ≥2 时动词后缀 ×N），chip tooltip 与子代理明细面板逐个实时展示运行中估算（tooltip 随原地改字同步 __tip 重画；面板 800ms tick 原地刷新 .subrate，汇总页运行块含 DB 尚无记录的新子代理）
     * → v98 额度实时选源恢复（v4-model-config 观察 + quota-providers 全窗快照上报 + byProvider 定向刷新、空选择 fail-closed）与 sub2api 额度 UI（今日/本月窗口、窗口行内金额明细、Key 总额度、订阅截止、账户余额标题）
     * → v99（主线并流）tooltip 伪边界 leave 过滤：Chrome 悬停链收缩/重算会补发 DOM 内部的 documentElement/tip mouseleave，tipLeaveAt 贴边判定后取触发时刻最深 :hover 元素甄别，仍悬停在本档具体元素上即伪 leave 一律忽略交回 mousemove 流（主线 v100 滚动豁免=本链 v106 同义，不另列）
     * → v99.1（主线并流）apiKey 模式 BigModel/Z.ai（bigmodel-api[-N]/zai-api[-N]）额度 chip 标题家族判定（issue #68；数据链在 quota-client）
     * → v99.2 思考中计时随语言本地化（中文「1 时 2 分 3 秒」/英文「1 h 2 m 3 s」，空格分隔、零段照旧省略）；回答末尾行采样时刻改完整中文日期时间（⏱ 2026 年 10 月 23 日 11 点 20 分 28 秒，token_rate.py format_turn_line 同步改版）
     * → v100 设置面板分区导航（ZCode 设置侧栏同款：左栏三组分区导航 + 内容区单分区显隐，激活项 aria-current="page"，选择持久化 zusage3.sec；面板窄于 620px 时导航收成 icon rail）
     * → v101 设置面板高度在打开瞬间按内容自然高锁定（切分区不再抖动，resize 只收紧不放大）
     * → v102 额度源预设模板（CC Switch/magpie 同款选模板只填 Key：官方域变体 chip 一键写入 secrets baseUrl，minimax 可信域机制推广到 siliconflow 币种随域；deepseek/openrouter/kimi/anthropic/mimo/volcano 附控制台取 Key 链接，走 openExternal 桥）
     * → v103 额度源列表卡片化布局（每源圆角卡片+间距，凭据框限宽 420px，长说明段落补水平边距；纯 CSS，结构行为不变）
     * → v104 源状态文案补 disabled=已关闭映射 + 主进程对显式关闭源统一报 disabled（修「开关已关却显示待查询」矛盾）；刷新/获取 Key 按钮补 title 提示，关闭源的刷新按钮禁用
     * → v105 「上下文容量」弹层（hover-card-content）内压缩上下文按钮：命中率行下方全宽胶囊按钮（原生 secondary 配色全走客户端语义变量），弹层关即卸载（Radix 无 forceMount）故 body MutationObserver + heavy 对账双触发、DOM 存在性幂等（多实例安全），插入锚=「剩余额度」border-t 段前（缺则容器尾）+位置兜回；点击弹原生 AlertDialog 视格确认框（遮罩/Esc/外点关闭、Enter 确认），确认后优先走 fiber 上原生残留的 onSendCompressionCommand("/compact")（SessionPane 压缩入口，不动输入框草稿），缺失回落官方 E2E 输入桥 __zcodeLexicalInputE2E.setText + 发送键（Lexical 直写 DOM 不生效，禁用该路径；草稿非空拒绝）
     * → v106 额度 tooltip 滚动豁免：hideTipsOnScroll 不再收 quotaTip（chip 固定 composer 工具行与 gitTip 同理），修思考中流式输出自动滚动致悬停弹出即灭；chip 随宿主重建 detach（无 mouseleave）由 scanRateLines 加 isConnected 健康检查兜底收起
     * → v107 压缩确认框补行为提示：压缩进行中发送新消息/停止会打断压缩（实测 16:27 新 turn 启动同秒 compact turn TURN_CANCELLED，cancelled_by_user=1；引擎对该次摘要流挂起 134s 无首 token 也不重试 retryable=0），确认框加 hint 行中性告知
     * → v108 压缩主通道按用户指定改为字面 "/compact" 输入提交（E2E 桥 setText+发送键；流式中 v4-stop 可见/草稿非空/发送键 disabled 三重拒绝），fiber 命令信封降兜底；hint 升级为「通常需 2-4 分钟且无进度反馈」（DB 实证：全库 compact 请求无首 token 但正常完成，72s-9.6min，14:44 同会话同模型 165s 成功先例；16:25/16:43 两次「卡住」实为 2m20s 被新消息 TURN_CANCELLED，非故障）
     * → v109 压缩主通道按用户指定改回直接调会话发送接口（fiber onSendCompressionCommand 命令信封：不碰输入框/发送键、流式中交引擎排队，修字面输入通道在生成中被发送键禁用卡住的问题），字面 "/compact" 输入提交降兜底（三重门控仅作用于兜底）
     * → v110 压缩提交函数改在弹框打开瞬间（弹层必存活、锚点几何可信）解析并缓存，修复确认时弹层已被 Radix 卸载、几何重解析退化为「离视口左上角最近」致多分栏把 /compact 发进错误会话（P1）；兜底字面输入通道的流式/发送键/草稿三重门控全部前置到 setText 之前（拒绝不再残留草稿）；Enter 确认限定焦点在弹框内（无焦点陷阱下防焦点外 Enter 误触发确认）
     * → v111 额度 chip 默认展示：quota_enabled 缺省开（显式 false 才关，真值链在 inject-main）；chip 二级门控 not_configured/unsupported 从静默隐藏改中性灰提示「额度 未配置/暂不支持」（源被 ⚙ 显式关闭仍隐藏），tooltip 补 info 分支引导配置
     * → v112 Start Plan 免费档池（quota-client 新增 zcode-start 适配器走 zcode.z.ai billing/balance 独立链，与 coding plan 的 monitor 端点分池；选源路由与 quotaFamily 判定补 start-plan 分支修 start-plan pane 误读 GLM Coding Max 池；chip 增「套餐」分段（windows.plan，one_time 发放池聚合已用%），tooltip 套餐池行按 expires 标记切「到期」措辞）
     * → v113 夜间审计加固：quotaBalanceText 内建转义（currency 是远程响应字符串，chip/tooltip 双 innerHTML sink；parts label/amount 单次转义修双重转义；「其他源」行标签转义归位；aria-label 走 plain 纯文本变体不读实体）→quotaTip 补内容签名幂等 __zuTipSig（同 gitTip，悬停期间周期对账不再打断文本选择）→子代理明细面板数据签名幂等（滚动位置/选择不被每 1.5s 推送整面板重建重置；运行中估算仍由面板 800ms tick 原地刷新）→额度 chip 签名重写保留 zu-qbusy（点击刷新动画不被推送截断，同 git chip）→⚙ 源列表 id/label/preset/keyUrl 属性级转义 aEsc（custom:<providerId> 可含用户自定义名）→live 速度 span 的 speedView.text 过 ttEsc（工具名是宿主/MCP 可控字符串）→渲染桥两处订阅回调尾部 updateLive() try 包裹（异常不冒进宿主 store 通知分发，诊断键 subLiveErr/bridgeLiveErr 记录）
     * → v114 积压清单清扫：remoteCache/remoteTodayCache/richTextCache/richTextAttempts 上限淘汰（长会话防无界增长）；dispose 清理补 __zusageDeliverTurnText/__zusageSidWs/__zusagePaneScopes（旧代闭包自卫之外的清理完整性）；诊断 lsVals 只转储 zusage 命名空间的 localStorage 键（宿主其余键值不进 diag 文件）
     * → v115 渲染循环省电（上游 xhwxt PR #26/#28 同源问题）：幽灵子树/遮挡命中/模态判定加 TTL 缓存（120/150ms，命中绑定元素矩形+模式），track 在 document.hidden 时整帧跳过；未采纳其 600ms↔2s 调度降频（heavy 600ms 对账是与 render 并列的 React 重写兜底契约，降频会让增强节点裸奔 2s）
     * → v116 「思考中」卡死修复（源码复核定案）：v87 合成分支条件收紧——仅「空窗口非终态（draft 空窗，v87 本意）或 control.phase=running」才合成思考中，删除「行非空」析取项（宿主 wire 快照 rows.window 恒为全序尾 60 行，末轮超窗的闲置会话整窗无 turnHeader，旧条件使其永久点亮思考中、切回重绑重新计时）；思考计时锚定 turnHeader.startedAt（宿主创建 header 恒写入，重绑不清零，缺字段回退首观测）→ v117 悬停命中区扩到整栏（fork lliangworld b21e3cf0 同源收编）：条目空隙/分隔符按 sep 中线就近归属、尾部空隙归末位条目，⚙ 与空条面维持保持不动；防闪烁改由节流+幂等承担
     * → v118 无障碍与主题重构（并行会话批次）：条目可聚焦（span tabindex / zu-sub 真按钮 + aria-label）、键盘可达 tooltip（focusin/focusout + Escape 收起）、focus-visible 焦点环、SVG 图标与思考动画改 currentColor 随主题、⚙ 面板请求-回执协议（requestId + __zusagePluginResult，feedbackVersion 1）、quota 源操作错误语义、统计行开关即时重扫
     * → v119 插件自动检查改为每 1 小时，更新区双语提示更新器变更需完全退出并重开
     * → v120 Git 手动刷新改请求-回执协议（askGitRefresh 带 path/requestId，主桥 gitTick 完成后经 __zusagePluginResult 回执、在途请求合并等待，按请求 path 校验结果）+ 状态条 aria-live sr-only 播报区（套餐额度查询中/Git 刷新状态）+ ⚙ 面板高度上限 82vh→90vh + 模态判定改按可见 dialog（display/visibility/opacity 过滤）
     * → v121 状态条 .ico 与 ⚙ 齿轮图标盒由 calc(字号+4px) 改为等宿主字号（24 格线性图标墨迹只占盒 75–83%，18px 顶满 1.3 行盒显大，且加法常量令比例随字号漂移 1.33×→1.20×；用户实机定 1.0×，.eb .ico 12px 特例不变）
     * → v122 Git chip 展开测量完整宽度并留 32px 迟滞余量，切断宿主 compact 反馈环（issue #100）
     * → v123 Git chip 锚点按电脑操作→上下文→模式→思考回退，排除隐藏探针并随可见锚点迁移（issue #103）
     * → v124 Git chip 固定左侧操作区，移除右侧上下文/思考回退
     * → v125 思考计时中文全紧邻「7分16秒」（时段间空格去除，用户要求；英文「7 m 16 s」不动）
     * → v126 思考计时英文数字与单位紧邻「7m 16s」（时段间留空格，用户要求）
     * → v127 tok/s 速度十档色（TPS_BANDS 唯一事实源，原始值分档含下限不含上限：<40 低速红 / 40–70 一般黄 / 70–150 流畅绿沿用原三档类名与实测色，150 起新增蓝紫系 zu-teal/zu-sky/zu-azure/zu-violet/zu-purple/zu-magenta，≥2000 Ultra 静态蓝紫渐变 + ✦ 星点（::before content:"✦"/"" AT 静音、@supports 外纯紫回退，浅色组同名覆盖渐变）；估算态与完成态同表分档（用户规格，原「估算态不分档」废止），无效值（负数/NaN/±∞）一律中性 dim 或回退 DB 绝不判低速，DB 回退分支负数/非有限不再渲染 chip；tooltip 档位行改动态「名称 · lo–hi t/s」消解 toFixed 舍入边界歧义，另加静态「颜色对照」图例（十档数值↔颜色升序一览，档位类与条面同源随主题切换）；额度正常态改额度蓝 #78a9ff/浅 #315fc4（.zu-qseg 专属基色，不碰全局 .ok——上下文与速度前三档仍绿），周期标签拆 zu-qlabel 子节点中性次级色常规字重（textContent/aria/tooltip 不变），quotaSegs 补 isFinite 门防 NaN/±∞ 落正常蓝；正常态再改 CCometixLine 同源柔和低饱和（用户规格）：普通窗灰蓝 #8abbd0/浅 #276f86、7 天窗按 quotaSegs 结构化 key 挂 zu-qweekly 淡紫 #b69ad8/浅 #76509f（不匹配显示文本），周期标签与数值同色成组仅标签降字重，上下文按钮正常绿改 #72c9a2/浅 #187b58（限按钮作用域，速度与全局 .ok 不动））
     * → v129 模型拉取分区（收编 HHQ-666/zcode-model-puller，MIT）：⚙ 基础组新分区列宿主 provider_config.json 的 API Key 型自定义供应商，经主进程拉取其 /models（候选端点探测、OpenAI data/Ollama models/顶层数组形状解析、Bearer+x-api-key 双头），弹窗勾选（已添加/新模型徽标、搜索过滤、全选/清空/仅选新、选中计数）后经 model-pull-apply 最小写回（personalModelIds+modelOrder 追加、providerModelRules 复制同供应商模板条目、同目录原子替换+滚动备份 .zusage-bak、未知键保留）；key 只在主进程内存、只发该 baseUrl 本域，不回渲染端不进日志；请求回执 20s 兜底超时（旧主进程无 action 时提示完全重启而非永久 loading）
     * → v130 拉取算法吸收 GLQQX/zcode-model-discovery-patch 与 linguo2625469/zcode-patcher：字段别名全集（id/modelId/name/model、context_length/contextWindow/context_window/limit/limits、max_completion_tokens/max_output_tokens/maxOutputTokens/limit/limits/top_provider、payload 增 result 形状）、多模态感知（architecture.input_modalities/input_modalities/modalities.input + vision/supports_vision 布尔 ⇒ 宿主 inputFormat 稀疏能力位，缺位写实 false）、思考档位感知（supported_efforts 去重截 16 ⇒ reasoningLevel.values）、models.dev 公共目录补缺（并行拉取 5s 超时失败静默降级、id 精确→basename 唯一匹配、字段级供应商优先、key 与本机数据绝不发往目录、进程内 1h 缓存）、applyModels 按模型写实 config（contextWindow/inputFormat/optionSpecs；元数据走主进程 fetchCache 闭环、渲染端只回传 id 无法注入字段；模板带 map 表达式的 optionSpecs 整体不覆盖防 values 换名失配；无依据字段保持模板原样、不编造默认值）；弹窗行新增 ctx/out 可见小字与档位 title，分区说明补 models.dev 联网披露；review 修复：勾选表/已添加表/metaById 改 null 原型（模型 id 来自远端，__proto__ 等键静默失败丢勾选态）、实例 dispose 同步摘除模型拉取弹窗与 Esc 监听（原仅整体 dispose 摘除，pane 关闭后弹窗跨代泄漏且确认回调 inactive 早退卡保存中文案）、重开面板停在模型拉取分区时立即刷新列表、请求兜底超时 20s→25s（主进程最坏双端点 20s 防假超时）、主进程响应体 8MB 限长解析与 tmp 文件名带 pid 防双实例竞写
     * → v131 额度/上下文五档色（用户规格 2026-10-27）：CTX_BANDS/QUOTA_BANDS 唯一事实源（{min,cls} 有序表，bandOf 从高到低首个命中），阈值 30/50/80/90（含下限不含上限）——额度 calm/norm/mid/high/crit=emerald/sky/amber/orange/rose（暗 400/浅 700），上下文 calm/norm/mid/high/crit=slate/indigo/violet/orange/red；data-zusage-band 与 zu-qb-* CSS 双主题成对；pct span 与 SVG 环一律继承按钮 currentColor（.zu-ctxpct.ok 系独立色废止）；tabular-nums 原已覆盖 .zu-quota/.zu-ctxpct；v92 百万窗口提前预警（40/60）与 v127 额度正常态灰蓝/7 天窗淡紫（按窗口类型着色）随「仅按百分比」规格废止；额度 ≥100% 满档保留呼吸闪烁特效（zu-qb-exc，用户规格；90–99 为 crit 纯色）；压缩过程态（exc）优先档保留；余额/Key 额度段挂 calm 档色
     * → v132 模型拉取挂载点迁移（用户指令）：⚙ 设置分区删除（ZU_SECTIONS/section/ensureMpProviders/syncMpList/startMpFetch/mpFeedback 全撤），改挂官方「模型设置⇒自定义供应商」的「+ 添加模型」按钮左侧（锚 data-testid=model-provider-add-model-button，额度 chip 同款 enhance/restore 契约：render/heavy 双对账+位置兜回+自清选择器 .zu-mp-host）；供应商归属优先读设置页表单 http(s) Base URL 归一化匹配（唯一命中直拉），否则单供应商直用/多供应商弹 zu-mp-pick 选择列表/无供应商弹提示；按钮视觉复刻原生 secondary 视格（同页 Tailwind utility bg-secondary h-7 rounded-lg），⚡ 图标 stroke currentColor；弹窗抽通用壳 openMpShell（勾选弹窗/供应商选择/错误提示共用），apply 成功关弹窗由宿主自动刷新列表；供应商归属改主判定=当前选择的供应商（读宿主源码定案：导航项 testid=model-provider-nav-item-<nodeKey>、custom 项 nodeKey=custom:<providerId>、选中项 data-state=selected），providerId 精确匹配不受编辑草稿影响；Base URL 匹配降兜底（专用 testid model-provider-base-url-input 优先于表单启发式），弹窗对齐 HHQ 形态（⚡统计标题/搜索占位/仅选新模型计数/已选中 n 个模型/蓝实底确认钮）并自带 .zu-light 随宿主主题实时换装；review 二轮修复：上下文按钮浅色档补 data-zusage-armed 特异性（浅色主题 norm~crit 曾被暗色 0,3,0 规则恒胜）、model-puller 非 ok 响应体显式 cancel（undici 连接卫生）、宿主按钮 ml-auto（锚容器 justify-between 三子项均匀分布致按钮居中）、确认钮改固定蓝 #3B82F6/#2563EB（客户端 --color-brand 深色主题是白系，白底白字隐形）、拉取按钮仅在选中的是 custom 供应商时挂载（锚 testid 全局唯一，内置/套餐页同 testid）、拉取中按钮文本「拉取中…」+图标旋转（原透明度脉冲无感知）
     * → v133 Git 计数缩写（用户规格 2026-10-28）：chip/tooltip 的行数·条目·↑↓·冲突计数 <1万原值，≥1万 中文（cnUnits 判定）万/亿、英文 k/M/B（k 门槛刻意抬到 1万，与 token fmt 的 K≥1000 不同，小写 k 至多两位小数去尾零紧邻）；仓库个数与 aria 播报保持原值
     * → v134 额度与上下文保留既有阈值并统一绿黄红三档视觉；统一字号为宿主基准减 1px，周期标签加粗并微调分隔符
     * → v136 编辑项目弹窗源文件夹行在名称下方显示完整路径（纯 CSS ::after attr(title)，零 DOM 注入 React 无感；.truncate 限定本地行、排除 fixedFolder break-all 全路径行防重复，多文件夹每行各取各的 title；长路径自动换行不做省略号（宿主 truncate 的 nowrap 继承进伪元素须显式 white-space:normal）；规则挂条样式表、由 <html> data-zusage-pp 门控，⚙ 通用区「项目完整路径」开关 zusage3.projPath 默认开即时生效；顺带清理未提交编辑遗留的 spawnInstance 陈旧重复块 566 行死代码并复原被覆写的 issue #55 注释）
     * → v137 源文件夹行点击即用系统文件管理器打开该目录（用户规格 2026-10-28，mac/Win 双平台）：主通道宿主桥 openInFileManager（Windows shell.openPath / macOS open 带 Finder 与 shell 双回退，raw path 免编码），旧主进程降级 openExternalFile、openExternal(file:)（白名单含 file:）；远程项目编辑器按 virtual-project-existing 标记排除，fixedFolder 行不在选择器内；多 pane 重复委托 500ms 同路径去重，document click 监听随实例 dispose 摘除；行加 cursor:pointer
     * → v138 重置卡倒计时改时分秒全档恒显（并行会话 rstmerge 线并流收编，用户规格 2026-10-28：精确到秒、随 600ms 对账实时逐秒跳动，rstSpanText 中文数字单位紧邻「3时05分30秒」、英文数字单位紧邻+时段间空格「3h 05m 30s」；rst tooltip 补 Escape 收起（v118 键盘可达契约）；⚙ 倒计时阈值语义不变——并流时保留 rstCdh 持久化，对方运行目录构建因旧基线缺失而误删，其 18:42 rstmerge 部署曾覆盖本项目 v136/v137 后经本线合并恢复）
     * → v139 合并 fork/main v1.5.5 线（PR #121 重置卡徽标、#122 倒计时秒级、#123 templateRules 回填、安装修复与 v1.5.5 发版）时收编遗漏的 model-puller 套餐源判定（4e431cc：detectSelectedCustomProviderId 带 anchor，BigModel 付费套餐详情页按 GLM Coding Max 付费卡区分放行、Start Plan 免费卡页不放行；挂载门控 btn 先查 + mpAnchor 诊断）——本项目快照缺该段曾致 overlay-model-pull 挂载契约测试红；overlay 版本线自此与对方 v136 撞号线并流，按合入顺序顺延
     * → v140 收口审查修复：openProjFolder 对 invoke 通道（openInFileManager/openExternalFile）挂空 catch——旧主进程无 handler 时异步 reject 会刷 unhandled rejection；review-fix-merge 流程产物
     * → v141 ⚙ 更新区在 API 限流且渠道清单兜底也失败时引导 GitCode 镜像口令（清单兜底本体在 plugin-updater/plugin-release 主进程链）
     * → v142 ⚙ 通用「状态条样式」双主题 opt-in（zusage3.theme 独立持久化，默认关=现状）：药丸形态=所属输入卡下方居中、内容定宽，.zu-pill 经 --zu-pill-* 逐项拷贝所属视觉表面（Highspeed 外壳优先）计算样式，随宿主主题/hover/focus/Highspeed 实时跟随——pillSurface 统一取色/定位/让位锚点，body 子树 MutationObserver + 祖先属性观察捕捉外壳原位增删与搬移（不依赖 600ms 对账），80ms 过渡采样按目标计数、表面搬离自动停止；条面精简：缓存命中率/请求次数/轮数/耗时/首字收进 tooltip（0 命中也显示 0%），窄窗 .zu-main 横向滚动 + focusin 滚入可视区、切回默认复位 scrollLeft，不触发默认态收缩/渐隐；⚙ 面板宽度在药丸下跟随所属卡（不再跨分栏），主题 radio 按实例分组 name 防多面板互斥；数据重建先绑 __tip 再恢复焦点，aria-describedby/tooltip 不丢；modalOpen 豁免 zusage-panel 自有面板（修设置面板被误判宿主模态整条收起）
     * → v143 药丸收口审查（review-fix-merge）：8px 双间距按宿主实测几何收敛——adjustPillBottom 沿所属 pane/dock 实测矩形补足让位并带 floor/不增长护栏，无法让位的绝对定位布局 visibility 安全隐藏（无每帧显隐抖动）；pillMarginTarget 落在 .chat-composer-input-surface，Highspeed 退出后默认卡重解析（composerCardOf 优先原生 data-testid 输入框）、宿主 margin 变更原值+优先级还原；悬停 tooltip 在 pill 下实时刷新隐藏明细并保留选区/滚动，焦点恢复区分 Escape 关闭与悬停接管；modalOpen 纳入 alertdialog；协调器候选补可见性过滤且已绑定输入框豁免 45% 阈值（上下分栏不再反复挂卸）；表面祖先观察改快照重建防泄漏
     * → v144 ⚙ radio 对齐修复：.zu-settings-langs/.zu-theme-options 的 label 显式声明 flex+align-items:center+gap:6px——原 label 继承 .panel label 的 flex-start 顶对齐（gap 14px），radio 圆钮相对文字中线偏上约 4.5px；新规则 (0,2,1) 特异性覆盖 (0,1,1) 基础规则，实测居中 delta=0
     * → v145 切回默认主题补还原 bar.style.visibility（pillUnsafe 安全隐藏是 pill 专属态，写入点仅 track 的 pill 分支；此前 pill 隐藏态下切回默认条永久不可见，十路评审 P1）
     * → v146 精简模式（theme 第三档 compact）：条永久隐藏但保留 DOM（<style>/ariaLive 随条存活、heavy 保条对抗 React 清子树）；生成速度改挂工具行 .zu-tsb（重置卡左侧，挂载/位置兜回/签名幂等照重置卡同款），内容=zuBarSpeedView 桥两态或 tpsBand DB 回退、无有效样本不渲染（用户拍板）；tooltip=速度读数+状态条摘要（本轮/会话/工具/今日/子代理，逐格开关继续生效、子代理行点击开明细）+tpsBandLegend+「打开设置」按钮（镜像齿轮开启分支，面板精简下贴输入卡定位）；updateLive 10Hz 心跳原地跟随；非精简主题 syncTpsChip 门控摘除；诊断 mode=compact
     * → v147 精简模式速率 chip 挪前导区（用户规格）：git chip 左侧——git 在时插其前、git 不在时占其锚位（cua-entry 后方/前导区末尾），两侧位置兜回收敛为 [锚][速率][git]（git 兜回容忍速率占相邻位防逐拍拉锯）；前导区发现失败回落尾随区（重置卡/额度组左侧）
     * → v148 精简速率 tooltip「打开设置」按钮右对齐（用户规格）：footer 改 flex 布局，说明文本 tps-note-t 占据剩余宽度、按钮 margin-left:auto 推至最右，长文本换行不断布局
     * → v149 精简速率 tooltip 摘要行单位 tok→token（用户规格，与回答末尾统计行的 token 措辞对齐）
     * → v150 修复精简模式 git chip 永不挂载（用户报告）：v147 的 git 兜回容忍条款（速率占锚位时不挪）误拦首次挂载——速率 chip 常驻锚位时 enhanceGitChip 每拍判"已就位"跳过插入；改为 chip 未连入 DOM 时无条件首挂（落速率后再由速率兜回收敛 [锚][速率][git]），容忍只用于已挂载的位置保持
     * → v151 工具状态词改版（用户规格）：Bash 动词「正在执行」→「工作中」，未知工具回退同改（正在执行 X→工作中 X）；工具计时分隔去中点（正在读取 · 4.3s→正在读取 4.3s 一并生效）
     * → v152 工具动词 Read「正在读取」→「读取中」（用户规格）
     * → v153 工具执行状态词定稿（用户规格）：Bash 与未知工具回退「工作中」→「执行中」（无名词回退英文 Working→Executing 对齐）
     * → v154 工具动词全面改「X中」体例（用户规格）：写入中/编辑中/搜索中/获取网页中/更新待办中/读取待办中/运行技能中/读取上下文中/发送消息中/获取任务输出中/停止任务中/编写工作流中（Read 读取中、Bash 执行中、Agent 子代理运行中此前已改；英文标签不变）
     * → v155 审查修复批（review-fix）：①compact 下 positionSubPanel 被隐藏条僵尸 .zu-sub 抢锚（零矩形把明细面板钉左上角）——chip 优先锚；②速率 tooltip 内容含秒表，悬停中 10Hz 整片重建吃掉「打开设置」/子代理行点击——显示中内容变化冻结只跟位置；③track compact 早退补两面板周期跟随；④自清选择器补 .zu-tsb、跨代采纳 chip 统一挂装（__zuWired 防重）修复热更后悬停/键盘失效；⑤closeSettings 焦点归还校验 offsetParent（compact 下不落隐藏 gear）；⑥enhanceGitChip 重复 var slotNode 清理。Web 同批：①③⑤（mousemove chips 归属校验只接本实例）+chip focus/blur 键盘可达对齐桌面
     * → v156 上下文按钮增强开关（issue #141）：⚙ 通用区新增「上下文按钮增强」checkbox（localStorage zusage3.ctxEnh，缺省开、仅显式 "0" 关），关闭走 enhanceCtxButton 关闭分支还原原生环/百分比且重置卡徽标继续维护（restore 顺带清徽标后立即重挂）
     * → v157 修复精简→默认切换残留空壳细线（用户报告）：compact 期 render 短路会让空壳条面（热更占位/清子树后未填过）因签名相等一直存活、切回默认露出细线数十秒；①离开精简立即恢复 display（compactHid 区分初载 none，初载不提前露条保 pill 定位契约）；②离开精简强制条面重建一次（lastHtml 清空）；③compact 短路加 main.children.length 门——空壳先补一次完整渲染（条隐藏不可见）；④render 公共尾部补 syncTpsChip（短路/直通两路都经）→ v158 并流 fork/main cmdkW 线（PR #140，原线 v146 与主线 v146 精简模式撞号按合入顺序顺延）：宿主命令中心（⌘K 搜索弹框）加宽加高开关（⚙ 通用区，zusage3.cmdkW 缺省开）：条样式表规则 max-width:max(32rem,80vw)!important（原生上限=宿主 quickPickDialogClassName 的 max-w-lg=512px，弹框基础类自带 w-full 窄窗本就满宽，故小窗保持原样）与高度同规格（弹框根 max(90dvh,calc(100dvh-6rem)) 不低于原生上限，cmdk 列表 440px 硬顶放宽为 max(440px,calc(90dvh-15rem)) 小窗保底），<html> data-zusage-cmdk 属性门控（applyCmdkW，与 v136 projPath 同款），:has(>[data-slot=command][cmdk-root]) 只命中 cmdk 弹框——命令中心/任务搜索/快捷指令共用该样式常量一并放宽，设置页等普通 Dialog 不受影响
     * → v159 重启提醒开关（issue #139）：⚙ 插件更新区新增「更新后提醒重启」复选框（zu-restart-notice），经主桥 restart-notice 动作原子写运行时 config.json 的 restart_notice（缺省开、显式 false 才关、异常值不静默）；session-start hook 的 session_notice 读同一键，关闭后每个新会话不再注入 🔴 重启/安装提醒引用块（/install-overlay 命令行输出与自动安装失败、桥补装的故障提示不受控）——工作流模式多会话不再被逐会话植入提醒 
     * → v160 Skill 运行期状态词显示「技能名·执行中」（用户规格，如「查阅·执行中」+计时）：turn-stats runningTool 透出截 160 字的 inputText，overlay 端 zuSkillName 提取 JSON name 字段（正则兜底、控制字符拒绝、超 24 字省略号截断），取不到回退「运行技能中」→ v161 状态条新增「项目累计」格：会话累计右侧渲染本项目（session.project_id）全部会话聚合（含子代理，口径同 session_usage；远端/不在本地库无字段不渲染），⚙ 状态条显示加「项目累计」开关（show.proj，默认开），精简摘要加同款行
     * → v162 状态词流光（用户规格）：速率 chip 纯状态词态（思考中…/工具动词/技能名·执行中）复刻宿主 .zcode-loading-label 同款流光——subtle→foreground→subtle 渐变 background-clip:text、1.4s 横向扫光、reduced-motion 停用；类名/关键帧自有命名（zu-shimmer/zu-loading-shimmer）不依赖宿主全局类；带 t/s 数值的估算/真实/DB 回退态不含
     * → v163 会话累计/项目累计 tooltip 增按模型明细行（top 8 按总量降序 + 「另有 N 个模型」，轻量行无 models 字段不显示）→ v164 tooltip 收口（用户规格）：模型明细全量展示去「另有」折叠、总和行置顶、键列自适应宽不换行、时间范围行 sticky 吸底（rt-pin，五个 tooltip 统一）→ v165 模型明细表格化对齐（rt-models display:table，整块共享最宽键列，token/次数列纵向对齐）→ v166 会话累计/项目累计时间范围精确到秒（fmtStartS，用户规格；其余三格保持到分）→ v167 模型行去 rt-atom（Chromium 表格内在宽度在 inline-block 边界断行致数值折行，真实浏览器实测）+ 带 rt-models 的 tooltip 宽度帽放宽 860px（zu-tip-wide，取最宽一行）→ v168 格面计数改 fmt 万/亿口径（用户规格：≥1万 N.NN万、≥1亿 N.NN亿；本轮次/会话轮次/项目会话次/工具总数四处，tooltip 与精简摘要保持原值）→ v169 同容器双条去重（Windows 用户报告：最小化/还原窗口来回切出现两根状态条）——宿主窗口状态切换可能短暂保留旧视图副本/重建编辑框，协调器瞬态出现两实例两根条落进同一张卡；heavy 对账每拍扫描：同卡可见 .zusage-root >1 或两根 body 兜底条矩形重叠过半时，data-zusage-slot 大者 hideBar 让位（对手消失经 track 自动复显；拆分窗格各卡各条不受影响）
     * → v170 tooltip 计数同口径（用户规格）：各 tooltip 标题/规模/工具/请求行与模型行、精简摘要行的次数/轮数/会话数全部走 fmt；子代理明细面板保持原值
     * → v171 修 issue #147（社区 @Mc-GrowlR 报告并给出方案，Windows 10 + ZCode 3.17.1）：划词 side chat 面板容器无 data-pane-id，被协调器 auto 兜底键当作独立 pane，同窗出现第二条状态条（Radix presence 常驻挂载，面板收起后幽灵 composer 仍持续命中扫描）；窗口存在真实 pane 键时丢弃 auto 键——老宿主全部候选均为 auto（单键）单实例行为不变、shadow/iframe 空文档兜底不受影响
     * → v172 待重启/待更新改由 ⚙ 齿轮红点提醒（restartNotice 开关改为控制红点；会话内文字重启提醒取消，plugin-updater 推送 markerAt 作红点代际，点进「插件更新」分区记为已查看）+ ⚙ 更新页「重启 ZCode」按钮（二次确认，主进程 relaunch 动作）+ 移除自动安装开关（hook 未注入一律自动装，auto_enabled/INSTALL_MESSAGE 会话出口删除）   // 悬停 ⚙ 面板可见；版本号随代际递增
     * → v173 强制 K/M/B 单位开关
     * → v174 辅助对话独立状态条（宿主 tabId 成键 + 实例配额 4+1、桥 scope 精确绑定、确定性统计行按会话根归属）→ v175 辅助对话回答末尾富文本与主分栏同规则（显式本地 scope + isCurrentTurn 活跃轮限定 + --current 的 promptTs 守卫；修宿主 modelDurationMs 只累计高速供应商致占位行永久「生成时长缺失」；富文本收集后统一发起、同 SID 只追活跃轮且 epoch 粘滞防多轮搅动）
     * → v177 review 修复批（10-agent 全量 review 闭环）：双条去重抑制不再被 track 每帧复显打穿（v169 Windows 双条场景实际失效的根因，复显前查 dupSuppress、heavy 每拍重评估解除）；精简下速率 chip 被摘除后子代理明细面板保持原位（不再回落隐藏条内全零 .zu-sub 抢锚钉视口左上角，web v103 同款）；精简短路块恢复 syncTpsChip 数据点 reapply（2976478 挪公共尾部后短路 return 到不了、与 git chip 不对称）；relaunch 无回执 4s 提示主进程可能是旧版需手动完全退出（旧 pollPluginRequests 白名单外动作静默丢弃）；待办红点指纹改分量级比较（更新装完后 latestVersion 分量退出不再误复亮）且 ack 幂等早退前先收敛本窗口红点；cnNum 切换补富文本 unitEpoch 在途竞态守卫（同 forceKmb）；detRootEl 落在宿主 data-session-id 写入窗口期时 heavy 按拍补算自愈；精简说明文案对齐 v147 挂载位（前导区 Git 左侧）→ v179 自动压缩阈值注入：⚙ 开关+模式+数值+状态行（enginePatch 随插件状态回推，__zusagePluginState 种子+拷贝行同 v172 纪律），主进程 engine-patch.cjs 按引擎 SHA256 白名单对 glm/zcode.cjs 打阈值改道补丁（锚点唯一性+use strict 指令位校验 fail-closed，hook 缺席/返回空双兜回 fail-open），阈值 autocompact.json 由引擎 hook 每轮决策 mtime 缓存读取——数值热生效、补丁冷生效（已运行 agent 子进程下个 spawn 起用）；ctx 按钮 hover 面板加「自动压缩 ~X%」行（acInfoText 按标称窗口口径，21K 预留近似还原）；关闭开关=按当前内容反向还原引擎字节；阈值任何形式钳 1% effective 地板防连环压缩→rapid-refill 熔断→ v180 重启按钮错位守卫（issue #158）：主进程 pushPluginState 携带 relaunchSupported 能力标记（与 relaunch 分支同文件、天然同步），浮层缺标记时隐藏按钮并显示「完全退出后重开」指引（syncUpdate + 点击守卫双处）；主进程 pollPluginRequests 白名单外动作兜底回执 unknown action，重启回执明确区分「主进程是旧版本」
     * → v183 子代理行内实时速率 chip（v4 Agent 行 testid 后缀即 childSessionId、与 v97 槽位键同源：运行期读槽位估算、完成后读泵快照 sub.list 真实加权速率；TPS 十档色；悬停 tooltip）
     * → v184 ⚙ 新增「子代理行内速率」开关（state.show.subRate，zusage3.show 整包持久、默认开；只门控行内展示）
     * → v185 实机修复批+review 修复批：后台子代理在宿主注册表无现成 store（运行期估算自 v97 起从未真正工作）→桥 v2 acquire 访问器按已验证 scope 解析子会话租约（仅 sess_subagent_ 前缀+本地）；tooltip 构建器改收数据包（buildTip(el.__zuT) 约定）；截断改从尾部取（保最新派发 8 个）；SUBRATE_DIAG 提模块级；诊断按 handle 判绑定；实例 dispose 摘行内 chip→ v186 本会话平均 token/s（PR #157 收编）：状态栏完成态主数字改会话加权平均（zusage avg_tps：Σ有效输出÷Σ生成窗口，main_turn 段、不含子代理），「均」前缀+按均值分档，最近一段/最近一轮退 tooltip；速率行/CLI 加「会话均」，精简 chip 同步；updateLive 会话归属取本 pane 行（lastView.session），缺席回退原行为→ v187 补回 v181 工具组状态词（PR #161 合并时 turn-stats runningGroupOf 块与 overlay 消费分支遗漏入库，仅存于运行目录热修副本）：turn-stats 复刻宿主 exploreGroup/executeGroup 合成规则（≥2 连续同类行成组、半截 JSON defer 透明、startedAt 锚定组首行），运行行落组尾时状态词显「查阅·执行中/终端·执行中」替代逐工具动词，计时从组头起算
     * → v188 自动压缩阈值注入按验收反馈简化：开关默认开（主进程 auto_compact_patch 缺省开、显式 false 关）；UI 只留百分比数值（留空=跟随引擎默认），模式下拉移除（引擎层 enabled:false/tokens/buffer 协议保留兼容，配置文件手写仍生效）；标题改「自动压缩上下文阈值注入/压缩上下文阈值数值」；状态行补 14px 水平内边距与 label 文本对齐
     * → v189 hover 面板阈值信息行移到「压缩上下文」按钮上方并追加下划线「调整」链接：点击复用 gear.click 完整路径打开 ⚙、切「通用」分区、scrollIntoView(nearest) 定位阈值数值行并高亮 3 秒（.zu-ac-flash，计时器实例级归属 dispose 清理）；info 结构改首文本节点+常驻链接（整行 textContent 覆盖会抹掉链接）
     * → v190 三处验收微调：hover 阈值行 text-align:left（与卡内其它行对齐）；高亮改琥珀左条+淡底（--color-brand 在宿主主题是白色系，outline 描边观感像输入框焦点）；⚙ 注入开关关闭或主进程未加载时数值行整行 hidden
     * → v191 hover 阈值行 token 数改走 fmt()：万/亿/K·M·B 与状态条、tooltip 同一转换链（跟随中文单位开关与强制 KMB 开关，中文至多两位小数去尾零）
     * → v192 hover 阈值行布局：去掉自加 6px 下边距（间距交给宿主 space-y-3 的 12px 节奏，与「平均缓存命中率」行 pt-3 距分割线一致）；行改 flex 两端对齐，「调整」链接居右
     * → v193 修 v192 贴按钮：宿主 space-y-3 是 Tailwind v4 :where() 零权重 margin-bottom，行上自写 margin 会按类名权重压掉它（v190 的 6px 显挤、v192 的 margin:0 贴紧同因）——删掉 margin 声明整段回落容器原生 12px 节奏
     * → v194 阈值百分比改总窗口口径+数值行 30-99 校验：设置 91=原生按钮走到 91% 触发、hover 显示 91%（旧口径按扣除 21K 输出预留后的有效窗口算，设置值与显示差约 2 个点被判为割裂）；引擎 hook 以 eff+21K 近似还原标称窗口并钳在 eff 内，writeConfig 白名单收紧 30-99，已打补丁引擎下次启动按 PROLOGUE_V1 原位换装新 hook；⚙ 数值超范围实时提示并拒绝提交
     * → v195 hover 卡新增新手说明行：阈值行下方小字（.zu-ac-hint，随行同生命周期）解释口径与后果——「按窗口总量计算（与顶部百分比同口径）；走到该比例时客户端会自动压缩较早的对话内容以腾出空间」；margin-top 收紧 space-y 间距（space-y v4 只写 margin-bottom，top 无冲突）
     * → v196 「调整」失灵诊断面包屑（下版移除）：openAcThresholdSettings 在 enter/after-gear/+150ms/row 各点写 __zusageDiag.acOpen（面板态、gear 可见性、条 display、分区、代际），closeSettings 写 acClose 调用者栈；v197 实证 acOpen 为空=点击未到达处理函数
     * → v198 修「调整」失灵：链接监听改 pointerdown（宿主疑似 mousedown 即关 hover 卡、click 到来前链接已被摘）+ 行级 click 兜底 + 捕获期点击写 localStorage 并在说明行回显（命中标绿/落空标红，诊断下版移除）
     * → v199 清理 v196-v198 诊断：acOpen/acClose/acClick 面包屑、localStorage 回显、命中/落空着色全摘；保留 v198 修复本体（pointerdown 主监听 + 行级 click 委托兜底），实机验收=电脑操作点击「调整」面板弹出且阈值行琥珀高亮
     * → v200 上下文按钮增强显示层优先镜像原生 aria-label 已用/总量（宿主 taskUsage，压缩后立即回落；issue #172 曾停在 DB 最近完成请求旧值 16.4%），解析不出回退 lastBand DB 口径（ctxOv/nativeCtxVal 优先级只作用兜底），exc 过程态档位仍优先，还原路径共用同一解析器（英文 UI restore 顺带修对）
     * → v201 合流：v200 撞号顺延（v200 已被并行线 issue #174 压缩按钮开关占用，8e6e1c0 先合入）
     * → v202 预估费用行：四格 tooltip（本轮/会话/项目/今日）按 models.dev 官方牌价估算费用（token_pricing.py 内置表 326 条 + serve 内 12h 同步 models.dev 与 er-api 汇率，pricing-cache.json 落盘），快照加 cost_usd（USD）与 fx，展示层 ×汇率显 ¥（无汇率降级 $），会话/项目模型明细行尾加各模型费用，「价格来源 models.dev」脚注可点（openExternal），费用行尾空心问号图标悬停弹说明小气泡（价格来源/计算公式/汇率来源三行，fxTip 独立浮层 + mouseover/out 委托 + 180ms 悬停桥，主 tip 收起/重建时同步收），汇率源主源失败兜底 exchangerate.fun（自定义 fx.url 不启用），⚙ 通用区开关默认开，本库口径：裸输入=input−cache_read−cache_creation 全价、缓存分价、output 已含思考不另计
     * → v203 红点仅承载待重启（发现新版未安装、更新成功且已热重载均不亮；分量级已读比较保留以兼容旧 seen 串）+ ⚙ 带待重启红点点击直接落「插件更新」分区（激活即 ack）+ 设置页新增「已更新成功，点击重启 ZCode 即可生效」提示条（旧主进程降级回原文字指引），分区切换提取 activateSettingsSec 单一出口
     * → v209 额度 chip .zu-quota 与重置卡徽标 .zu-ctxrst 左右内边距 6px→3px + 模型选择触发按钮（chat-model-select-trigger）左内边距减半：文本态 8→4px、图标态 6→3px（!important 压宿主 group 变体）（用户规格 2026-11-02）
     * → v210 时间范围行全部精确到秒（v166 会话/项目累计先行的 fmtStartS 扩展到本轮/今日合计与速率 tooltip 最近一段；fmtStart 仅剩「最后活动」行）（用户规格 2026-11-02）
     * → v211 本轮 tooltip「单次耗时/首字延迟」改「平均耗时/平均延迟」（zusage 快照 last_turn 新增 avg_duration_ms/avg_ttft_ms，对 model_usage 该轮已完成 main_turn 行 >0 样本求均值；turn_usage.ttft_ms 聚合列实测口径不明不可依赖，旧快照缺字段整行不渲染）+ 本轮格面移除时长/首字两段（耗时只在 tooltip），精简摘要「本轮」行时长随同改平均（用户规格 2026-11-02）
     * → v212 Git chip 分隔符 .zu-git-sep 间距收紧：字面「 · 」改纯点+左右 2px 内边距（多仓段与 ?N 未跟踪段两处同源；用户规格 2026-11-02）
     * → v213 状态条格序调整：今日合计提前到会话累计之后（速度→本轮→会话→今日→项目→工具→子代理→⚙），速率 tooltip「状态条摘要」行序随同对齐（用户规格 2026-11-02）
     * → v214 项目累计统计卡改版：tooltip 重构为「标题+统计范围（全部请求·含子代理）、总用量/请求次数/预估费用三 KPI（费用旁统一说明问号）、输入(命中率)/输出(含思考)/缓存写入明细、会话·轮·工具·重试规模行、模型四列表格（默认 6 项可展开全部，排序对副本）、时间范围（em dash）」，作用域 .zu-project-tip + :has 样式（不动共享 .tip/.rt-* 规则），展开态实例级归属键（sid:started）局部更新不重建整卡，触发项 zu-pj-item 标记，卡片内 Escape 关闭并归还焦点，focusout 进卡片不误关，positionTip 钳底边，费用全链复用 v202（0 有效/缺失 —/开关关整格收）
     * → v215 六统计卡统计卡化：本轮/会话累计/今日合计/子代理四格 tooltip 统一 zu-stat-tip 视觉体系（速度统计卡公共构造：scope 标签+双读数 hero 主读数档位色、两行五列网格窄窗重排、速度卡宽帽 760px :has 作用域；明细面板内模型行问号图标弹费用说明气泡，复用 fxTip 单例同款委托）（用户规格 2026-11-02）
     * → v215.1 速度卡去费用行与模型明细（用户规格：速度 tooltip 只留读数与时间范围，费用唯一承接处=各卡明细面板与 fxTip 气泡）
     * → v217 子代理统一浮层：.zu-sub-pop 双栏单组件替代「悬停五段卡 tooltip+点击独立明细面板」两套旧 UI（preview/pinned 状态机：悬停预览、首次点击固定、面板内操作转固定、Escape/关闭/外点统一收且焦点归还+500ms 悬停抑制；选中按 sid 维护、运行中未入库槽位进导航、签名幂等重建保滚动、会话切换即关、入口断连即关；任务页 _sub_item 逐任务模型用量表/预估费用/平均速率档色行/最后活动全格式时间，zusage sub.list 单项同步扩展；精简入口 chip.__zuOpenSub 归一指向同一浮层）（实机验收 2026-11-03）
     * → v218 速度卡三修（实机反馈）：悬停冻结 updateLive tipFor 判定改 contains（旧恒 false 致悬停中 tooltip 不冻结）；右格「最近一段」改读 lastView.last.tps（zuBarSpeedView 无 latest 字段恒缺）；图例 ≥2000 Ultra 改渐变圆点并禁 ✦ 伪元素（星点破形）
     * → v219 ⚙「状态条样式」（默认/药丸/精简单选+精简说明行）从「通用」分区移入「状态条显示」分区卡首，纯分区归属调整，控件与持久化行为不变
     * → v222 速度卡 tooltip 补「时间范围」行（用户规格，参考四格 tooltip 同款式）：主数字为会话均/桥态取会话累计口径（started→last_at，与会话累计 tooltip 同源），「最近一段」回退态保持段范围；起点缺失整行不渲染（半程范围无意义）；三处 speedCardHTML 调用点（桥态 buildLiveTip/DB 回退/精简 chip）同批生效
     * → v223 ⚙ 面板关闭按钮命中区外扩（原并行线编号 v220，合入顺延；::after inset:-6px、hover 反馈同步，约 20×24px→32×36px）：按钮四周 head 空白点击原本无反应，用户实测「悬停 × 上点不动、不灵敏」；CDP 真实点击定责为命中区过小（事件链与面板几何均无缺陷），纯命中区修复，不改布局与视觉
     * → v224 速度卡悬停实时刷新二次修复（实机反馈）：v218 只改了 tipFor 判定，新 tip 串仍写到格内 .zu-live span，而 __tip 宿主与 drawTip 读取都在 .it 格元素上——条件每 tick 命中、重画的仍是整条渲染时的旧串，悬停中「当前读数」冻结在最后一次整条渲染的值（chip 已跳动、tooltip 停在「思考中…2秒」）；改写回格元素（liveEl.closest(".it")），悬停中每 tick 跟手重画，未悬停也保持新鲜
     * → v225（v224 并行线 PR #198 先合入，本线顺延）⚙ 自动压缩状态行区分「引擎被单独热更」（issue #191）：桌面 build 已登记而引擎 sha 脱钩时明示热更事实与漂移 sha 前 12 位（引擎补丁新增 drifted 字段，主进程传入 appVersion 按点分界前缀匹配登记表），替代误导性的"版本不在支持名单"；lastError 后缀此时与 sha 重复不再拼接；fail-closed 判定不变
     * → v226 ⚙ 两项（用户需求 2026-11-03；v226 已被并行线自动压缩状态行占用，顺延）：①六格显示开关（本轮/会话累计/项目累计/工具调用/今日合计/子代理）全部关闭时样式自动转精简（边缘触发只在「变得全关」那一拍切档，zusage3.autoCompact 记录来源主题 default|pill，重开任一格恢复、面板手动改档即解除；药丸来源同样触发）②默认样式新增「水平对齐」三选一（zusage3.barJust：均分 space-between 缺省不挂类/居左 flex-start/居右——居右不用字面 flex-end，LTR 下 start 侧溢出不可滚动也不计入 scrollWidth 会废掉收缩检测与 .zu-clip 渐隐，改首格 margin-left:auto 等效右聚拢、溢出方向与兜底不变；设置块仅默认档显示，applyBarTheme 随档显隐并同步条上 zu-just-* 类）
     * → v227 预估费用说明气泡悬停保活（fxTip 是 body 级独立浮层、挂在主 tip 之外：指针从 ? 图标移入气泡被文档 mousemove「条外」分支按 left-bar 强制收主 tip、hideTip 同步收气泡，v202 起悬停说明气泡即灭；子代理浮层路径同被 preview-leave 倒计时收走面板。mousemove 处理器节流前新增分支：fxTip 显示中且目标在气泡内视同仍在 tooltip 上——保住主 tip 与气泡、取消越顶宽限与子代理面板延迟关闭，离开气泡回落原判定）
     * → v228 速度 chip 完成态去「· 近X」尾缀（用户规格；编号顺延避让已合并的 v226(PR #200)与 v227(PR #202 fx-tip-keepalive)）：条面格与精简 chip 同批去掉 dbTps 尾缀，主数字只显会话均（或最近一段）；「最近一段」读数保留在 tooltip 右格不受影响
     * → v230 压缩轮不再显示「本轮统计不可用」（编号顺延：原 v238 号，v229 已由并行合入的 PR #207 占用、v231 起由并行未合线自占）：上下文压缩（手动/自动同链）是 query_source='compact' 的辅助轮（DB 有完整数字且已计入今日/会话累计，但消息流无正文、header 零输出），旧逻辑按 v74 零输出明示规则误插误导占位——实测压缩轮投影=turnHeader+timelineMarker(marker.type='compact') 而 header.executionKind 恒 'agent'（ek 探针证伪初版假设），turn-stats get() 以 isCompact 识别，overlay 对压缩完成轮不新插/撤下已插行（宿主「上下文已压缩」提示已承载语义）；kinds/tmr 为 det 诊断字段；v74 真实零输出轮行为不变
     * → v231 统计卡标题拼接名称与垂直居中（用户规格三轮迭代一并入库；编号顺延避让并行已合入的 v229(PR #207, issue #205)——v228 后 overlay 台账实际未占用，按共享代际台账撞号声明让号）：①项目累计卡拼项目名——zusage _project_usage 附 name=启动目录末段（正反斜杠归一，缺目录/旧快照判空不渲染），.zu-pj-pname 字号颜色同规模行 .zu-pj-scale；②会话累计卡拼会话名——快照行 title 三处本就产出，纯渲染端：statHead 加可选第三参仅会话累计卡传、/\s+/g 压空白、缺 title 判空不渲染，.zu-st-name 360px 省略号；③名称与标题垂直居中——标题容器带名称时切 .zu-tt-name（display:flex;align-items:center），行内 baseline/bottom 对齐会被 18px 大字 descent 拖得视觉偏低（实机指认），flex 子项自动块化、省略号仍成立
     * → v232 速度 tooltip「最近 20 段」柱状图：zusage 快照 session 行新增 speed_segs=最近 ≤20 条已完成 main_turn 有效速度段（_row_gen_ms 窗口与 avg_tps 同款口径、辅助源/子代理/碎段不计，v 保留原始浮点供档位与柱高按原始值判断；speedCardHTML 带 segs 时切「左读数卡+右图表」布局——左卡=当前读数/档位胶囊/加权平均说明，「最近一段」右格由最新柱承载，无 segs 的旧快照/远端旧版保持 v215 原布局），柱顶读数恒一位小数与柱同轴心、最新段加粗，Y 轴 0 起整洁刻度并按「信息卡横向覆盖最右约 1/3 柱」约束迭代刻度保证最高柱读数不被压住，X 轴=分段真实完成时间本地时区 MM-DD HH:mm 稀疏显示、首末恒留，最新段描边高亮+「最新」徽标，柱体颜色沿用 TPS_BANDS 档位类（ultra 渐变深浅主题显式 border-box 覆盖防 clip:text 裁没），段值 ≥1000 t/s（读数 6 字符）或窄窗口（plot min-width+横滚）保读数永不重叠；柱级悬停/键盘焦点弹信息卡——tip 本体委托 + 实例闭包存悬停段下标经 speedTipRebuild 编进串（签名幂等重建不丢状态、离开回落最新段、会话切换重置），render 接管对速度格补 drawTip 使打开中随快照跟手（焦点/选区在 tip 内时跳过），图表横滚位置跨重建保留；精简 chip tooltip 不带图表
     * → v233 速度卡三删+读数自适应（用户规格）：①删「统计会话全部已完成请求：工具等待不计，不含子代理。」口径行（DB 回退与精简摘要两处，Σ输出÷Σ生成耗时等其余口径保留）；②删柱状图「最新」徽标（最新段描边与加粗读数保留，plot 高 200→184）；③删「每段完成后更新；不足 20 段时显示实际数量。」脚注（live/回退两处）；④左卡「当前读数」估宽分级自适应（超长状态词降字号+允许换行，不再被 156px 左卡裁切；分级实现见同批改动）
     * → v234 柱状图 20 段→14 段、释放空间给左卡（用户规格）：zusage 新常量 _SPEED_SEGS_MAX=14（与 last.tps 回查的 _TPS_LOOKBACK 分离，扫描窗 42 行凑 14 条有效段）+ speedSegsOf 渲染端截 14 + 两处口径行「最近 20 段：…」改 14；左卡 156→300px（内宽 278），主数字删 +12px 覆盖回基础 ui+22 大字，估宽分级阈值重算 ≤7.5/≤11.5、fit2 +6→+10px；plot min-width 600→420（pitch≥30）、wide 780→560、xEvery 估算基数 620→460/最小标签距 44→30（14 柱满宽全显时间标签）
     * → v235 速度 tooltip 多状态结构化重构（用户设计图规格）：zuBarSpeedView 追加结构化字段 kind/statusText/nameText/nameFull/elapsedText/speedValue/speedIsEstimated/speedSource/activeCount/noteText（八类 tool/toolgroup/skill/subagent/thinking/estimate/avg/real，text/cls/phase/band/latest 逐字保留、状态判断不解析文案）；speedCardHTML 新增 o.status 分层左卡模板（zu-sl-status 状态标题+子代理 ×N 徽标 / zu-sl-name 名称两行省略+title 全名 / zu-sl-main 主数值或计时 / zu-sl-unit / zu-sl-note 辅助），数值型走档位色、工具/Skill/思考/子代理保持 dim，o.main 拼装路径为精简 chip 等旧调用方保留；子代理估速前缀 ≈、无效估速显「估算中…」不补 0；buildLiveTip/fallback 传结构化状态，scope 标签按真实状态映射（工具执行中/工具组执行中/Skill 执行中/子代理运行中/思考中/生成中估算/会话平均/本轮真实速度），思考态左卡内嵌脑动效图标；柱状图 14→17 段（_SPEED_SEGS_MAX=17、渲染端截 17、口径行改 17），plot min-width 420→500/wide 560→680/xEvery 基数 460→500/最小标签距 30→29 配平左卡 300→250px
     * → v236 速度 tooltip 三修（用户实机反馈）：①信息卡改为悬停/键盘聚焦柱体时才渲染（默认不再常驻最新段上方，cur 高亮随之仅悬停态、latest 描边保留）；②X 轴时间标签最小距 29→44（17 柱 pitch≈29 必隔列、间距 ×2，修复标签拥挤）；③非 wide 图表删 plot min-width（随容器压缩+稀疏标签兜底），任何窗口宽度不出横向滚动条（wide ≥1000 t/s 保留横滚），速度卡宽帽 860→1040
     * → v237 修时间标签裁半（用户实机截图）：v236 的 border-box 配平让 X 轴行内容区只剩 20px、两行时间（25px）被 wrap 的 overflow-y:hidden 裁掉半行——X 行 24→29px（4 padding+25 两行）、plot 高 184→189，列配平随之 160+29
     * → v239 速度 tooltip 100% 复刻设计图（用户拍板以设计图为准，撤销 v233 删口径/v236 悬停才显卡）：信息卡恒在（默认最新段带「（最新）」+虚线引线连柱，悬停切段）、左卡状态图标+「当前读数」标签+档位色状态标题、颜色对照单行横排、统计口径左标题右分段+时间范围同卡、带图表时不渲染脚注
     * → v240 柱状图 17→10 段（zusage _SPEED_SEGS_MAX=10、渲染端截 10、口径文案同改）、柱宽 max-width 22→15px（-30%）、信息卡恢复仅悬停/聚焦才显示（撤销 v239 常驻）、左卡下半区加「峰值/最低/最新」概览填空、速度卡宽帽 1040→860、plot min-width 500→340
     * → v241 速度 tooltip 按设计图复刻：柱状图取当前会话最近 10 次（可跨天）、左卡标题行/主读数/说明行文案按设计图对齐（工具组「查阅」、Skill「执行中」、说明行统一「X · 正在执行」）、前缀「估/均」小号灰字、主体区垂直居中填空
     * → v242 速度 tooltip review 修复批（十 subagent 审查）：focusout/mouseout relatedTarget 守卫修 Tab 跨柱焦点断裂与双重建闪烁、render 接管 pill 主题补焦点守卫、wide 横滚复活（plot 420）、spanFrom 收严最坏一半 + CARD_H 36（实高 35.6 校准）、real 去档位胶囊、skill 标题统一无空格「·执行中」、工具组 statusText 回归完整短语、liveScopeMap real/estimate 用词对齐、「当前读数」标签与有效数值同门（修 subagent 数值误杀回归）、左卡 border-box 250/双规则合并/padding 12、标题档位色与单行省略、浅色 ultra 图例圆点 clip 修正、hero :has 单列、柱 role=img、17 段/常驻卡/帽 1040 等过期注释清理、测试补八态直调/概览三格/前缀/（最新）角标/图例行/几何不重叠断言
     * → v243 更新日志「发布页」链接 GitCode 渠道改指 /releases 列表页（tag 深链页对本项目 API 创建的 Release 一律「找不到或无权限」，GitCode 平台路由 bug 2026-11-04 实测；GitHub 渠道保持精确 tag 深链；镜像/未核实回退路径同规）
     * → v244 重启按钮反馈与延迟（用户报告「点击没反应、等很久才退出」——大头是宿主 app.quit 优雅退出链要关窗并逐个终止会话/扩展子进程，可达数十秒，插件无法绕过）：确认发送即「正在重启…」+禁用+预期文案替代「发出即恢复」伪装无反应，4s 无回执/失败/90s 仍存活三路还原（ok 后挂 90s 兜底防 quit 被会话/扩展阻止永久卡死；4s 超时已还原则不再挂）；syncUpdate 重绘保持禁用与提示；主进程 relaunch 固定 300ms 延迟改回执送达后 30ms 退出（800ms 渲染端无响应硬兜底）；v245（同批提交）quit 前 hide 全部窗口——退出屏障期窗口不再可见干等，主进程 15s unhide 哨兵在 quit 未发生时恢复可见
     * → v246 用户手改批：速度图未悬停（hoverIdx<0）不渲染信息卡、span 只按 capOut 留柱顶读数净空，刻度基数补 6/7.5 防跳档空旷；X 轴同日去重（仅首枚显示标签柱与跨日首柱渲染日期行，其余同日只显 HH:mm）；本轮/今日合计首格改「总用量」、今日缓存命中率并入 grid3 输入列副行、本轮平均耗时/延迟/总耗时行改 --sub 弱化段、会话累计 scale 行分隔符改前缀式并删末项请求数、工具表 <50ms 显「<0.1s」弱化、子代理浮层 KPI 副行改命中率/含思考/缓存写入+平均速率并入 KPI、项目卡范围+scope 合并单胶囊+隐藏「按用量排序」+子代理浮层模型表去底色改行线、本轮输出速度单位 tok/s→t/s、图例 ultra 点隐藏与 inline 间距收紧、tbody scrollbar-gutter:stable
     * → v247 悬浮窗口激活方式（issue 用户反馈：滑过误触遮挡）：⚙ 通用新增「点击激活悬浮窗口」开关（zusage3.tipClick 缺省关=停留 1 秒、仅显式 "1" 开=点击）；统计卡/子代理浮层 closed→open 改由独立 1000ms 定时器承接（排程置于 150ms 节流之前防快速滑入静止后永不触发、按命中元素 key 去重续期、到点按当前坐标 elementFromPoint 重命中抗 render 1.5s 重建 + :hover 最深元素复核），已开 tip 切相邻格保持即时，键盘 focusin 即时打开不变，取消统一落 hideTip/各 return 分支，定时器随 dispose 清理；点击模式 bar.click 接管 .it 并用 focusTipAt 避开 focusin→click 首击抵消（复用移出条面/Escape 关闭链，不另起 pin），fxTip/速度信息卡/工具栏 chip 与宿主原生 hover-card 不在本次范围→ v248 预估费用说明气泡「当前模型」随卡携带模型上下文（上一会话已完成、已部署未提交，与已合入的 v249（PR #224）并行开发，随本批补录入库）：四个统计卡与子代理浮层汇总的 KPI 费用问号随卡携带模型上下文（fxqIcon：data-model/data-rates=按用量最多模型+data-mcount+data-mscope），单模型显该模型四价、多模型沿项目卡口径显「计价范围」、无模型明细不显模型行，default 借 last 分支删除
     * → v249 用户裁定简化：「点击激活悬浮窗口」关闭（缺省）不再做停留 1 秒，恢复即时悬停原语义（v247 的 1000ms 定时器链 HOVER_OPEN_DELAY_MS/hoverSchedule/hoverCheck/hoverCancel 整体移除，mousemove 恢复 v246 逐行为）；开关开启仍为点击激活（bar.click 接管 .it + focusTipAt 防首击抵消、子代理 preview 关闭改 pinned 打开），设置项/文档口径同步为「悬停立即显示 ↔ 点击才打开」两态
     * → v250 速度柱状图按轮聚合+悬停卡全格式时间与轮明细+柱间距收紧（用户三项规格；编号顺延避让已合入的 v249「点击激活简化」PR #224）：zusage _speed_segments 改按 turn_id 合并一次提问的全部请求（v=Σ有效输出÷Σ生成窗口、逐问同口径），随段携带 m/i/o/n/c 供悬停信息卡渲染 模型/Token 用量（含输入·输出拆分）/请求次数/预估费用（数字格式化经 o.fmtTok/fmtCnt/fmtMoney 回调，费用随 state.cost 门控，旧快照缺字段按行省略，CARD_H 按实际明细行数校准）；悬停卡时间改全格式 yyyy-MM-dd HH:mm:ss；X 轴每个显示标签恒带月日两行（同日去重废止）；柱宽 calc(20%+12px) 使柱白任意宽度恒精确收紧 20%；段→轮措辞（最近 N 轮/第 N 轮）
     * → v251 套餐额度显示口径开关（⚙ 套餐额度分区「显示剩余额度」，zusage3.quotaRemain 缺省关=已用%，纯渲染偏好不进 config.json）：开启后 chip 面分段数字与 aria、tooltip 窗口行/Key 总额度行/其他源摘要行改按剩余%（100−已用 同一窗口池补数，quotaRemainPct 钳 [0,100]）打头，绝对值窗口行内 已用/剩余 明细互换顺序；档位色恒按已用原始值判定（quota.md 契约）不随口径反转；余额/Key 剩余额度单段与团队/未配置/错误形态不受影响
     * → v252 模型拉取同步提供商侧配置（issue #236）：零兄弟供应商首拉写实最小骨架+有据元数据（contextWindow/inputFormat/档位/输出上限），档位按强度梯排序（宿主默认档=values 末项），Copilot capabilities 别名，api.json 档位目录按需后台补缺（大体量不阻塞，缓存后下次拉取生效），套餐源接目录补缺；弹窗行「未获取配置」中性提示+脚注披露只增不覆盖；档位索引落运行目录缓存（24h stale-while-revalidate 跨重启复用），目录后台补拉时行内「档位补拉中…」状态+脚注说明
     * → v253 本轮/今日合计 tooltip 模型明细改项目卡式四列表格（zu-pj-mhead+statTable，费用列随 state.cost 门控；本轮 rt-models 行式退役，精简摘要保留）+ 本轮 tooltip 删「速度＝Σ…未参与测速」口径行（unrated_output 字段照旧生产）
     * → v254 生成速度 Tooltip 全面重构（范围/时间双 Tab 共 20 组合 + 按时间/会话/项目维度：zusage 新增真实库有界轮表 speed_history（短键+索引表+2s 缓存，单一 Σ有效输出÷Σ生成窗口口径，旧 speed_segs 契约不动），渲染端纯函数聚合；16 根细柱定宽居中、十档 TPS_BANDS 同源、删除均值虚线/统计口径大段/底部时间行/图表预览；右上角日历时间胶囊（title 全格式）、左卡历史均值与生成中估算分离、柱 hover 五字段自定义卡（时间区间/档位速度/多模型/Token 总量含输入输出/预估费用缺失态）、单行十档图例、空桶显空柱不显 0、远端身份下「全部」清晰降级、旧快照/精简 chip 回退原布局；Tab/dim/柱 hover 全走 tip 本体既有事件委托与签名幂等重建，不新增 IPC/定时器/全局监听）
     * → v255 真实宿主验收三修（X 轴短时分标签+30px 裁切杜绝长时间戳重叠、左卡实时状态降为独立 note 且标题中性化「当前筛选 · 历史统计」避免工具执行中配历史均值语义错位、V2 实时状态变量更名 spdLiveStatus 与 buildLiveTip 旧局部同名隔离）
     * → v256 修复「速度 Tooltip 有时新、有时旧」（用户实机报告）：根因=统一轮表只在 serve 常驻链产出，主进程常驻进程空闲回收/重启/降级时回退 zusage.py json 一次性帧缺 speed_history，spdRebuildOr 返回 null 整卡回退旧版；①zusage snapshot 增显式 include_speed_history 门控，serve 与桌面 json 都产出轮表（远端子进程 ZUSAGE_REMOTE_CHILD=1 排除，CLI/MCP/远端 stdout 契约不变）；②overlay __zusageUpdate 粘性保留最近一份有界轮表，缺字段帧不再闪回旧卡（空轮表不粘性）；③精简模式 tpsChipTipHTML 与 tpsTip 浮层补齐 V2 接线（双 Tab/维度/柱 hover 全走浮层本体委托、状态落 chip 数据包、V2 卡放行签名重建），V2 宽帽规则补 .zusage-tps-tip 宿主；冷文件 inject-main 未改，热重载即生效
     * → v257 追堵「首帧缺轮表」（用户 11:21 再现旧卡，渲染端 diag 实证已 v256）：v256 粘性只在代际内有效，热重载/重启后的新代际粘性为空，而 `_speed_history_safe` 在完成轮瞬间的 WAL 写窗口偶发抛错返回 None——首帧恰逢失败时无值可粘，仍回退旧卡。①safe 失败先短重试一次（50ms，新常驻进程首查撞写窗口时多半已放行；缓存 TTL 内不重扫），再失败跨 dbkey 回退最近一次成功轮表（`_SPEED_HISTORY_STALE_MS` 10 分钟上限，轮表是历史统计分钟级陈旧可接受，下一帧成功即覆盖）；②`__zusageUpdate` 帧级诊断 `FATAL.spdFrame`（has/sticky/turns，原地更新）——再出现象 diag 直接区分「数据链缺帧」与「粘性未建立」，不再靠截图反推
     * → v258 spdTip 取证诊断（用户 11:37 在 v257+首帧 has=1 下仍见旧卡，数据/代码/本地模拟三查均无异常，纯推理到头）：buildLiveTip/html(d)/tpsChipTipHTML 三条速度 tooltip 路径在 V2 成功时记 `FATAL.spdTip={t,src:"v2-live|v2-html|v2-chip",turns}`、回退时记 `{src:"fb-live|fb-html|fb-chip",turns,range,period,sid尾8}`，spdRebuildOr null 分支加 `FATAL.spdNull`（typeof FATAL 守卫不破坏 VM 切片）——diag 直接给出真实路径与当时轮表长度，定位后移除
     * → v259 宿主多视图顶部 48px [app-region:drag] 标题栏拖拽条穿透上层浮层（Electron 拖拽区按几何命中，覆盖层未显式 no-drag 不阻挡）：面板 top:8px 时头部 ✕ 落在条内，真实点击被窗口拖拽吞掉（新建任务页实报「设置关闭无效」，面板内导航点击正常与症状吻合）；.zusage-panel（设置+子代理浮层）/.tip（全部 tooltip 根）/.zu-mp-ov/.zu-compact-dlg/.zu-rot-pk-dlg 显式 -webkit-app-region:no-drag，把自身矩形从拖拽区减掉（宿主自家浮层与全屏屏障同款修法，app.asar 实证）
     * → v260 静态桥缺席兜底（同内容仓库版记 v258，合入时按合入顺序归一；G2 跨版本免重打桥）：readFiberPaneScope 沿 React fiber 回溯 SessionPane 作用域（detOwnerOf/sidePaneKeyOf 的 tabId 同款兜底；限深 24、撞外层会话/分栏根止步、多候选歧义拒绝，校验与静态属性分支同规）；turn-stats.js 运行时合成 BRIDGE_TEMPLATE v2 同契约三访问器（Map.prototype 一次性探针捕获宿主注册表 + installRuntimeBridge 注入口）
     * → v261 spdRender 取证补强（老会话完成态仍见旧卡而 spdTip 恒被 v2-live 每 tick 覆盖，hover 瞬间的整条渲染记录无法存活）：html(d) 整条渲染专记 `FATAL.spdRender={t,src:v2-html|fb-html,pane,sid尾8,turns,hasH,range,period,dim}`（独立字段不被覆盖），spdTip/spdRender 均带 pane 实例标识（多实例共享 diag 分不清写入者），spdRebuildOr null 分支补 spdNull 原因取证（typeof FATAL 守卫）；本版=运行目录 v260 合流超集基线 + 本诊断（v260 已含速度线全部修复与并行线 v259/v260 桥兜底）
     * → v262 根治「空渲染污染共享数据」（spdRender 铁证定案：用户复现时刻整条渲染 hasH:false / spdNull hType:undefined，而前后帧 has=1——`render(d)` 首行无条件 `state.data = d`，实例 spawn 首渲染/桥空窗的 `render(state.data || {session:{},...})` 把空对象写进共享数据、抹掉统一轮表，窗口内 hover 即 fb-html 旧卡；切会话 tab 触发 pane 重建恰好高频制造该窗口，故「老会话旧卡、新会话正常」）：render 改条件写 `if (d && d.session && d.session.sid) state.data = d`——空对象渲染不再抹掉轮表，spawn 实例后续 updateLive 直接用上一真帧渲染（比旧行为更快出 V2）；真帧写入链（__zusageUpdate 外层）不变
     * → v263 根治「范围/时间 Tab 点击无效」（用户实报 P0）：①根因=生成中 updateLive 每 100ms 重编 V2 整卡（估算/计时走字让 tipSig 每 tick 变化），mousedown 命中的按钮在 mouseup 前被 innerHTML 替换、click 落到共同祖先 closest(".zu-sv-tab") 为 null；Tab 切换提前到 tip pointerdown 委托（重建窗口前同步生效，click 保留键盘/兜底，同值幂等共存），按下即进 600ms 交互冻结保下拉展开；②updateLive 冻结扩 mouseInBar（悬停保活不整卡重绘，数字冻结在进入时刻，typeof 守卫兼容 VM 切片）；③compact tpsTip 面：Tab 同款 pointerdown（tpsTabActivate）+ showTpsTip 撤销 v255 对 V2 卡的冻结放行（悬停中统一冻结，交互路径清 __zuTipSig 天然放行）；④视觉 12 项（视觉审查 Agent 实测截图清单）：Tab 选中态纯白改柔和强调 rgba(87,200,255,.14)+恒字重 600 防跳动、hover 补背景反馈，左卡删「Σ有效输出 ÷ Σ生成耗时」公式行、标题改弱化「历史统计 · 不含进行中请求」（.zu-sl-title 仅本卡作用域覆写，旧八态卡不动）、主数字 +22px，X 轴跨日首柱两行 MM/DD+HH:mm 且跨日柱稀疏化必显、xEvery 8⇒6 收紧标签间隙，图例 Ultra 补 ✦，维度下拉补 ▾ chevron，标题 +6px/时间胶囊 padding 4px 10px，间距归 8/12 节奏，柱组居中+删 --zu-sv-n 死配置
     * → v264 第二根因收口（实机点击仍关 tooltip 定案）：tip 内控件点击 ⇒ pointerdown 处理器同步重编 innerHTML ⇒ 被点按钮 detach ⇒ 焦点跌落 body ⇒ focusout(relatedTarget=null) 曾无条件 mouseInBar=false + hideTip(true,"focus-leave") 强制关 tooltip——切换生效了用户也看不见（旧版 click-only 同样中招，这是「Tab 点击无效」体感的第二半）。修复：mouseInBar（指针悬停在条面/tooltip 上）时降级 hideTip(false) 交总闸拦截，指针真正移开由 mousemove 判定；纯键盘 mouseInBar 已 false 维持原强制关。行为级回归：切片派发 focusout 断言悬停中 [false,"focus-leave"]/离场 [true,"focus-leave"]
     * → v265 按下即建总闸（实机第 4 次点击实验定案的第三根因）：tooltip 常经 focusin 打开（点击 .it 聚焦），快速移动/合成指针下 mousemove 采样可能全部被 150ms 节流丢弃、mouseInBar 停留 false，随后一次快照推送的 render-orphan 接管失败即关掉正在交互的 tooltip，点击 Tab 落在消息区；pointerdown 委托开头 mouseInBar=true + cancelTipGrace，「指针按在 tip 内」先于一切判定生效，render-orphan 受总闸拦截，下一 mousemove 重新判定
     * → v266 render-orphan 悬停保留（第三根因彻底收口）：生成中宿主 phase 切换（思考↔工具↔正文）每次走 render 慢路径整条重建条面，条目结构变化时接管失败曾直接 hideTip(false,"render-orphan")——快速移动/合成指针下 mouseInBar 常 false（mousemove 采样被 150ms 节流丢弃，tooltip 经 focusin 打开），悬停中的 tooltip 随每次 phase 切换闪断、点击 Tab 落在消息区（实机第 4/5 次点击实验定案）。修复：mousemove 处理器开头（节流前）记 lastPt；接管失败时指针仍在 tip 覆盖矩形内则保留旧内容原地显示（不重画、不收），指针一动由 mousemove 重新判定；条外维持原收起
     * → v267 lastPt typeof 守卫（v266 裸引用打破 overlay-fx-tip-keepalive/overlay-tip-activation 的 mousemove 切片沙箱，与 v265 mouseInBar 同款教训：实例作用域新增变量一律 typeof 守卫或同步补切片夹具）
     * → v268 粘性跨代际（用户实报「速度 tooltips 现在变成老版本了」定案）：v255 粘性是模块级变量，热重载/重启后新代际为 null，新代际首帧恰逢 serve 空闲回收/重启窗口（本地实测 serve pid 数分钟内 8576⇒11362 频繁重启；json 链本地实测 1268 轮/197 会话产出正常）即回退旧卡；修复 = 粘性写 window.__zusageSpdSticky（旧实例不清除、新实例继承，跨热重载/重启持久）+ 四处 V2 消费点（buildLiveTip v2h / html(d) spdRebuildOr / tpsTip 数据包）统一 lastSpeedHistory 兜底——帧缺轮表时以最近一份有界轮表顶上（历史统计分钟级陈旧可接受，v257 同取舍），下一帧成功即覆盖
     * → v269 lastSpeedHistory typeof 守卫（第三次同款教训：v268 三处裸引用打破 overlay-speed-chart 旧图切片沙箱 3 例——实例/模块新增变量被切片引用必须 typeof 守卫已三令五申）
     * → v270 用户实机验收四修：①「项目」范围按用户口径重定义=全部项目对比（原当前项目与「会话」差异过小，用户实报「应该是取 zcode 所有的项目」；默认维度按项目，dims=[project,time]，不再按 panePid 过滤，切到项目时 session 维度归 project）；②维度切换后 Tab 无效——结合①数据差异过小造成「无反应」假象，随①消除；③右上时间胶囊月日前带年（跨年两端各自带年）；④hover 卡时间行同日区间压缩（右侧只补时分秒）+ zu-sv-twrap 允许换行，长区间不再省略号截断
     * → v271 点击任意位置关闭根治（用户实报）：tip 内按压后 1.2s 硬保活窗——hideTip 对非 win-leave/escape 的 force 一律降级交总闸（left-bar 命中区边缘误判/焦点跌落/宿主重渲染等任何路径）、focusout 在窗内直接不关；pointerdown 记 lastTipDownAt（typeof 守卫兼容切片）；win-leave（真失焦）与 Escape 保留立即收
     * → v272 维度切换功能移除（用户裁定）：图表恒按时间聚合——删图表头维度下拉（tip+tpsTip 两处 change 委托、dimSel 拼装、四条 CSS）、speedTabActivate/tpsTabActivate 的 dim 归位规则；「项目」范围恢复当前项目语义（恒时间维度下「全部项目」与「全部」完全等价），标题加「当前项目 ·」前缀；speedSel.dim 结构保留恒 time（会话切换重置兼容）
     * → v273 自适应布局+稀疏可视化+筛选栏重设计（用户 8 张截图 Goal）：①plot 自适应——删 inline 定宽，in-flow spacer（max(240, n*30+12)px）撑宽 + min-width:calc(100% - 30px) 拉满容器，柱组 flex 居中，多桶 spacer 触发横滚，网格/Y 轴/hover 共享同一 plot 坐标系（少柱不再左侧堆积大空白）；②hover 卡锚点改中心相对式 left:calc(50% + off)（plot 宽不再可算）；③today 有效桶 ≤3 且全桶 ≥4 默认聚焦有效时段，图表头「显示完整时间轴/仅显示有记录时段」次级按钮切换（speedSel.focus，切筛选重置，不改统计口径），聚焦带「仅显示有记录时段」提示；④数据覆盖提示 zu-sc-cov：今天「有记录 x/M 小时」、近 7 天「仅 x/7 天有记录」、本月「本月 x/N 天有记录」（分母=已发生时段，不含未来）；⑤筛选工具栏两端对齐——范围组左、时间组右（.zu-sv-time margin-left:auto），删分隔符，与统计卡/图表两缘对齐；⑥左卡精简——删「不含进行中请求」，实时状态并入标题行右侧轻量 zu-sl-sub（不再混入指标间），单柱时峰值/最低/最新 zu-sl-solo 弱化；⑦时间胶囊智能格式——同日「MM/DD HH:MM – HH:MM」、跨日不带年、跨月/跨年两端带年（v270 全带年撤销）；会话切换 speedSel.focus 重置
     * → v274 完整规格补齐（第二轮 Goal）：①spdChartLayout 统一布局参数入口（colPitch/spacerW/xEvery/valEvery 单处决定）；②柱顶数值稀疏化 valShown——n>8 按 ceil(n/8) 抽稀、首末与悬停柱恒显，16 柱不再数值重叠（hover 卡兜底完整值）；③最新柱 latest 弱化描边；④单点/双点 coverage 追加「暂无足够数据观察趋势」；⑤空态追加「尝试选择更长时间范围」弱化引导；⑥bkeys 截尾仅剩 recent（v273 聚焦改造时已自然移除非 recent 截断，超宽由 spacer 横滚承接不丢桶）
     * → v275 点击偶发关闭+快速切换卡死双修（用户实报）：①tip 原生 pointermove 直接保活（mousemove 处理器 150ms 节流采样盲区让 mouseInBar 停留 false，left-bar 等 force 路径就能关掉交互中 tooltip；pointermove 高频纯赋值绕开节流盲区，总闸始终可靠）；②整卡重编 rAF 合并 scheduleSpeedRebuild——快速来回切 Tab 每次指针按下同步 innerHTML 重建形成重建风暴（卡死体感），同帧多次切换只重建一次，切片沙箱无 rAF 自动退回同步（既有 pointerdown 契约测试不变）；③dispose 取消待合并 rAF；④tipStats.hideSeq 最近 8 次收起原因序列（diag 定性偶发关闭）
     * → v276 撤销 v275 的 rAF 合并（用户实报「会话切到项目卡死」定案）：被遮挡窗口的渲染帧暂停让 rAF 永不执行（本机 ZCode 常被 Chrome/飞书遮挡），切 Tab 排程的重编永不落地、tooltip 僵在旧内容；恢复同步重编（单次 1-3ms 可承受，「重建风暴」为伪问题），保留 v275 的 pointermove 保活与 hideSeq 诊断——遮挡环境一切交互路径必须同步落地
     * → v277 win-leave 降级可取消宽限（用户实报「点击 tab 仍自动关闭」，hideSeq 铁证 win-leave）：点击 Tab 引发的合成 documentElement mouseleave/瞬态 blur 与真离开在触发点无法区分，tipBoundaryHide 立即 force 关把正常交互打死；降级为 400ms 可取消宽限（cancelTipGrace 共用定时器，pointermove/mousemove 落回即取消），真离开半秒后收；取证 cause 带触发源（blur/edge）与 document.hasFocus 焦点态
     * → v278 更新失败可见性（issue #247）：updater 检查/安装失败落盘 plugin-update.json lastError（成功即清），⚙ 更新区在非 error 相位显示「上次更新失败」行；hook 链按 HOST_TARGETS 判已装版本 × 宿主 build 未登记适配时强制立即升级 + 会话明确提示（去重），marketplace 刷新重试 + 清单新鲜度校验点名宿主 CLI 静默失败
     * → v279 速度卡 Header 单行重构（第三轮 UI Goal §3/§5/§7）：标题居左、范围/时间双 Tab 组成连续操作区整体靠右，旧独立筛选行与顶部时间胶囊删除，窄窗 flex-wrap 整体降级不裁剪；统计时间迁至图表标题栏右端轻量文字（calendar 图标 + 紧凑区间 + title 完整 YYYY-MM-DD HH:mm:ss 区间），单位 t/s 紧随图表标题；左卡标题层改「平均速度」+ 小号「历史统计」标识（.zu-sl-k 行删除）；旧图共享类仅 .zu-sv-root/.zu-sv-chart 作用域覆写不受影响
     * → v280 速度卡横滚位置记忆（用户实报 全部×全部 拉到末尾、关闭 tooltip 再开回到开头）：speedCardV2HTML 根节点携带 data-sv-key=范围|时间 选择键；tpsTip 重编分支（showTpsTip 非冻结路径）重建前从旧 DOM 捕获 .zu-sc-wrap scrollLeft 连同键存储、键同才回填（hover/心跳重编不跳回头部、关闭再开含数据刷新后恢复原位、切范围/时间键变自动归零）；全量 tip drawTip 横滚保留从 keepTop-only 扩展到重开路径并加同键守卫（v232 盲恢复改键同回填，V1 旧图无 zu-sv-root 键按空串键行为不变）
     * → v281 速度卡专项双修（第三轮专项 Goal）：P1 图表列宽稳定——V2 注入样式由仅钳 max-width 改 width+max-width 同值 !important（width=min(960px,calc(100vw-24px))、border-box，压过 .tip 的 width:max-content 与 tpsTip 内联 max-width:520），右图表列 flex:1 1 0 + min-width:0、滚动容器定宽 100%，列宽不再随 plot spacer（n×30+12）与图表头文案反向撑缩，Tab 切换整卡宽度恒定（视口足宽恒 960、窄窗恒 vw-24）；P0 hover 信息卡裁剪根治——卡从 .zu-sv-plot（被 .zu-sc-wrap overflow 滚动容器裁剪）移到 body 级 Portal .zu-sv-portal（模块单例、类名挂 .zusage-quota-tip 复用 boot 旧代清理链、pointer-events:none、z-index 同 tooltip 层 2147483646 且 DOM 序在后），内容经 SPD_PORTAL 侧信道（纯字符串、VM 切片安全、消费即清）由 showTpsTip/zuSpeedChartPick/speedRebuildNow 渲染定位，按柱体 getBoundingClientRect 右上⇒左上⇒钳边避让视口（safe 10px），横向滚动 capture 相重定位（柱滚出 wrap 视口即收），切 Tab/hover=-1/收起路径（hideTpsTip/hideTip）立即隐藏不留孤儿
     * → v282 档位说明浮层与 Tab 低对比选中专项（第四轮 UI Goal）：底部常驻十档图例整体移除（.zu-sv-legend 包装/分割线/占位全删，整卡高度由 Header+统计主体决定），改由图表标题栏「单位：t/s」旁问号按钮承载——hover/focus 即显不点击、Escape 只收浮层、icon→卡保活（延时收+卡内取消）、柱体 Portal 互斥（双方 show 互收防双层浮窗）、按柱体 rect 下方→上方→钳边定位、body 级浮层脱离 overflow 裁剪 + 显示移尾（B1 同款）+ dispose/热更双清理链；十档内容 spdLegendCardHTML 自 TPS_BANDS 升序生成（颜色/星标/边界与柱体、chip 同源唯一事实），当前档位高亮读按钮 data-sv-band（整卡重编自动更新、空数据不高亮）；Tab 选中态对齐 Hover 低对比背景（去 rgba(87,200,255) 蓝块：on=白 .07/浅色黑 .06 + 发丝内描边区分持续选中，on:hover .09/.07 轻微提亮，字重恒 600 维持 v263 防选中加宽纪律）
     * → v283 档位说明浮层微调（用户反馈）：最大宽度 560→800px（仍钳 calc(100vw-24px)）；显示时左缘对齐宿主 conversation-bottom-dock-transition（composer 容器）而非整窗口/图标锚定，dock 缺失回退图标左缘、越出右缘钳边（与 v282 避让策略叠加）
     * → v284 主卡定宽 800+左缘对齐宿主 dock（用户反馈澄清：上轮 800/dock 对齐实为主 tooltip 而非档位浮层）：V2 注入样式定宽 960→800（width+max-width 同值 !important 不变）；tpsTip 链 showTpsTip 在 V2 卡圤位后左缘改对齐 conversation-bottom-dock-transition（缺失回退 chip 锚定，垂直不变）；全量 tip 链 drawTip 渲染 V2 内容时写 tip.__zuDockLeft、positionTip 每帧消费（rAF 跟随不回退回 chip 锚定），非 V2 内容 null 走原锚定
     * → v285 速度卡左缘对齐锚元素（用户反馈：热重载后仍居中，指定基于 .it 速度格左侧对齐）：废弃 v284 的 conversation-bottom-dock-transition 宿主类名依赖（实测未生效），改为 positionTip 在 V2 卡（tip.__zuAlignLeft，drawTip 按 .zu-sv-root 置位）时 left=锚元素（.it 格）左缘钳边；tpsTip 紧凑链删 v284 dock 覆盖（原本就是 chip 左缘钳边）；档位说明浮层左缘改对齐主 tooltip 容器左缘（与主卡构图一致，替换 v283 dock 对齐）
     * → v286 图表标题栏精修（第五轮 UI Goal）：标题 600/+2（V2 作用域覆写，不过重）；「单位：t/s」收为轻量「t/s」徽章（弱化前景+微亮底+圆角 5px，视觉优先级 标题＞单位＞档位入口）；问号换专用 Speed Bands SVG（细圆环+三级递增速度柱，currentColor 继承按钮色态，18px 视觉/26px 命中），aria-label 改「查看速度档位说明」；十档浮层/互斥/保活/清理链全部沿用 v282 机制不变
     * → v287 修复批：速度卡远端判定改只认快照 remote 标（本地 scoped 行也带 workspace_identity，旧判定把本地 pane 选「全部」误降级为本会话并显「远端会话仅显示本会话历史」）；精简链 tpsTabActivate 聚焦按钮改 t0.speedHover=-1（原 t.speedHover 在声明前引用必抛 TypeError，0 也会误高亮第 0 柱）
     * → v288 会话累计模型明细费用列随 ⚙ 预估费用开关门控（原 v215 内联四列表漏门控，v253 共享 statModelsTable 收编时漏掉本卡——开关关闭后仍渲染「预估费用」表头与 ¥ 单元格；换 statModelsTable(sess.models) 与本轮/今日同源，关时收三列、空明细整块不渲染）
     * → v289 火山方舟额度修复（issue #260/#261）：tooltip「其他源」行抽公共 helper otherSourcesRow 并在 info（未配置/暂不支持）分支同样渲染——主源不可展示时后台已查询成功的源（如火山 AK/SK）不再被提前 return 吞掉；其他源标签对复合源 id（vendor:providerId）回退裸厂商键查找；剩余口径（quotaRemain）在其他源行保持不变
     * → v290 速度卡交互与标签（2026-11-08 用户规格）：图表区滚轮横滚（tpsTip 本体 wheel 委托，deltaY→scrollLeft，不可横滚不拦截）；每柱恒显时间标签（8px 下 5 字符可容纳，稀疏化废弃）
     * → v291 速度历史热力图（本月月历/全部历史 GitHub 风格双形态，档位色同源 TPS_BANDS、无记录中性灰、未来弱日期号）+ FATAL.gen 代际号进 diag（重注入取证不依赖计数字段归零）+ 首开/键变滚到最右
     * → v292 月历定稿第一轮：标题去粒度词改「范围 · 时间 · 平均速度」三段式；整卡定高 315px 四形态同高；跨月占位不越出星期对齐
     * → v293 月历设计图规格：列头周首日号与格中心对齐、7 行 1fr 铺满、滚动条样式落元素本体（v293.1）
     * → v294 月历格专项：低饱和档位底 22% 混卡片色（v294.1 拍板去左色条靠底色辨档）、文字统一吃前景色、space-between 布局+min-height 治越界、容器查询三档字号
     * → v295 月历布局铺满（6 列×行 1fr 均分、紧凑态隐数字 hover 兜底）+ 柱状图系列修订八项：顺序时间恢复（v295.7 撤 v290 倒序）、柱距 24px 恒显时间（v295.17）、Y 轴刻度列外移滚动容器（v295.18）、首开滚最右（v295.13）等
     * → v296 热力图「全部历史」改最近 365 天窗口（周日起对齐补齐、窗外透明占位、无数据卡覆盖统计 v296.1）+ 方格随容器宽自适应横滚
     * → v297 热力图动态字号（6~14px 纯算术择优、宿主量测 __zusageSpdMonRect 一次回写、今日格加深 v297.1、分段高度诊断 v297.2、⚙ 面板同款 v297.3）
     * → v298 chip 主数字改最后一轮真实速度（去「均」前缀，tooltip 左卡保留会话加权均，两处各自成立；无最后一轮真实值时面留空不显会话均）+ Y 轴刻度锁定柱区基线（v298.1）+ 左卡标题随时间 Tab 五命名（v298.2）+ 档位徽标下模型名（v298.4）+ 量测时机挂 display:block 后（08）
     * → v299 本轮 tooltip 紧凑化（三行 KPI 家族首卡：statKpi 辅助行参数、模型表 headRight/tableOnly、工具/重试迁模型标题行右）
     * → v300 会话累计卡紧凑化（同三行 KPI 形态）+ 会话总耗时跨会话长时长换算 + zusage 会话级平均耗时/平均首字延迟/Σ生成耗时聚合（>0 门控，旧快照降级）
     * → v301 今日合计卡紧凑化 + 三张统计卡共用 KPI SVG 图标（KPI_ICON_PATHS）+ zusage 今日聚合扩平均耗时/首字延迟列 + 缓存命中率入输入格副行
     * → v302 统计卡行结构定名（请求次数/请求轮数/请求会话层级行、「总耗时」「平均输出速度」统一命名）+ zusage 今日去重会话数与 Σ工具调用（v302.2）+ 会话/今日模型标题行右并入工具统计（v302.3）
     * → v303 项目累计卡紧凑化（根类并入 .zu-stat-tip--project 统计卡家族）+ zusage _project_usage 新聚合（平均耗时/平均首字延迟/总耗时/跨分片合成 avg_tps）+ 刻度列外移联动（v303.3/v303.4）
     * → v304 工具调用卡紧凑化（定宽四列+sticky 表头+行 hover）+ statKpi 标题图标参数 + zusage 子代理单任务耗时/轮数聚合（v304.1）+ 模型名立方体 SVG 胶囊（v304.2）
     * → v305 收口审查修复批（review-fix-merge）：轮播可视化编辑器 when: 键白名单+提示行转义（堵存储型注入面）；手写显式 false 高级条件保存保留、false 不再渲染为勾选态；热力图「共 N 天」覆盖统计 var 提升修复（原恒退兜底文案）且分母对齐可视窗口；今日 tooltip 轮数/会话数旧远端缺字段显 —；今日/项目 avg 耗时与项目 avg_tps 过滤 main_turn（与 avg_tps 同口径）；devKeepTip 持久化+re-click 放行；__zusageSpdMonRect 代际清理；speed_v2 聚焦切换测试随功能移除删除；未编号同批内容——轮播自定义短语可视化编辑器+文本模式、内置词包拆独立分片 04-rotator-builtin-packs.js（16 包）、⚙ 轮播分区「原作者」按钮、速度卡覆盖提示/聚焦按钮移除（2026-11-07 文案批）
     * → v306 精简 tooltip 幽灵行框修复（\x01 结构化 HTML 哨兵只在主链 drawTip 被 tip.firstChild.slice(1) 剥除，精简链 showTpsTip 直塞 innerHTML 不剥——控制字符落成文本节点被 .tip 的 white-space:pre-line 撑出 ~20px 幽灵行框，V2 卡定高 300+overflow:hidden 下整卡下坠、底部被裁，实报上下 padding 不对称；补齐同语义 charCodeAt 剥除）+ 状态轮播主开关默认关闭（2026-11-09 用户规格：新用户/从未写过设置的用户不自动启用，显式开/关过的存量配置经 loadRotatorConfig 布尔覆盖原样保留）+ 速率 chip 右键直开设置（2026-11-09 用户规格：精简下 chip 是唯一常驻入口，contextmenu 镜像 .tps-cfg 路径——先收 tooltip 再开面板，并压掉宿主原生右键菜单）
     * → v307 速度 tooltip 左卡「生成中估 X t/s」note 行删除（2026-11-09 用户规格）：生成中估算只留标题旁「生成中（估算）」徽标，瞬时估算值不再与历史均值同卡并列；完成态会话均被误标「生成中估」的边界（v298 speedValue 保留 avg 语义 × v263 门控只看 speedValue>0）一并消失（.zu-sl-note CSS 保留——旧版 speedCardHTML 回退卡仍用）；未编号同批内容——速度卡模型行原生 title 改纯 CSS data-tip 伪元素气泡（2026-11-09 用户实报：宿主内原生 title 不弹——生成期重建打断驻留 + Electron 宿主对 title 气泡不可靠，同轮播 zu-rot-tipt 先例）+ 悬停模型列表不省略（spdAggregate 增 withNames 仅整体口径产出全量 modelNames，消费点唯一带 fallback）+ 模型行补 aria-label 全名单（伪元素 content:attr 不进可访问树）
     * → v308 切换任务主线程阻塞修复（用户实报「来回切换任务卡很久才反应」）：gitMount 的 live() 幽灵判定从裸 inGhostSubtree 改走 ghostOf 120ms TTL 缓存——裸调用逐祖先 getComputedStyle 强制样式重算，恰在切换的 React 重挂风暴（样式树最脏）里被 render/heavy 高频触发，CDP CPU 采样归因 inGhostSubtree 436ms/9.4s 近乎全部经 gitMount→live（每次切换聚集 ~48ms，与长任务 72-102ms 时刻逐一吻合），缓存路径实测仅 2ms；判定语义与 track 每帧 ghostOf(composer) 同款；未编号同批内容——.zu-sv-bars 由 space-between 改 flex-start + 两侧 5px padding（修少柱如「最近 3 轮」柱顶 nowrap 数值越缘撑出 ~2px 横向滚动）+ 单柱 zu-sl-solo 弱化移除（2026-11-09 用户规格，含 CSS）+ 合入审查撤销同批误入的 hovFreeze 悬停冻结（08 分片 render 接管链：与已合并 v224「悬停中 tooltip 随快照跟手刷新」契约冲突致 pill-theme 4 例红，其原生 title 驻留动机已被 v307 data-tip 气泡消解，净 diff 与 fork/main 逐字节一致）
     * → v309 拉取模型「确认添加并保存」先探测后保存（用户实报 OpenHub-Gemini Base URL 少 /v1：宿主实际请求 {base}/chat/completions 得 405，界面报 "Model request failed."）：勾选 ≤24 个时逐模型 model-pull-probe （主进程按宿主同款 URL 语义发最小对话请求——openai 两型不自动补 /v1、anthropic 归一化补 /v1 拼/messages、套餐源=套餐 baseUrl+messages+Bearer；刻意不走 candidateUrls 兼容改写以复现宿主真实路径），行内状态 chip （检测中/可用+延迟/失败，title=分类原因+实际 URL+脱敏摘录）并发 4 刷新，全过自动写入、有失败自动取消勾选保留弹窗（可重新勾选强制添加，旧主进程 unknown action 降级直接保存；inject-main 白名单加 model-pull-probe，model-puller 增 probeModel/分类/脱敏）
     * → v310 拉取模型探测体验收口（用户实测两报）：①失败原因悬停不显示——v309 在 chip 上挂的原生 title 在 Electron 宿主内不弹（v307 同款实证），改 data-tip 伪元素气泡（从 chip 左侧水平弹出、行内垂直居中，避开 .zu-mp-items 的 overflow:auto 裁剪，双语 aria-label 同步）；②路径错配自动修复而非红字提示——主进程探测 404/405 时对 ±/v1 邻域候选实测，命中即把新 Base URL 读-改-原子写回 provider_config（与 applyModels 共享 applyBusy 写闸、同供应商单飞：全选模型同 URL 全失败只测一轮只写一次），模型按新 base 重试，弹窗绿字披露 「已自动修复 Base URL 并写入供应商配置」（.zu-mp-fix），修复候选也失败时失败原因附「已尝试自动修复」；探测 ask 兜底 25s 改 65s（探测+修复+重试最坏约 45s 不能被错杀）；修复限定 openai 两型（anthropic 型宿主自动补 /v1 无此错配、套餐源 baseUrl 不代改）
     * → v311 辅助档位写实（用户实报：添加后宿主「测试模型」报 reasoning_effort "none" 被上游拒绝——宿主 testModelConnectivity 绑 values[0] 最低档，openai 两型内置 catch-all 把默认最低档 disabled 映射成 wire "none"（zcode-builtin.json modelApiRules[2]/[3] 同款语义），Gemini 严格上游只收 minimal..max；探测链基础连通后追加辅助档位验证：按 catch-all 同款语义发 values[0] 等效 wire 值，被 400 拒绝时从错误文案解析上游接受集（解析失败退化为逐候选实测），验证后写实合法档位表——模型规则已存在直接写规则（values-only 稀疏合法、带 map 自洽结构不动），未落盘模型写 fetchCache 元数据由 applyModels 统一落盘（绝不在探测路径新建规则防双写重复），绿字披露「思考档位写入 minimal/…」；失败新增 reasoning 类文案附上游接受集；错误摘录保留完整脱敏文本供解析
     * → v312 输入类型/模型能力自动匹配（用户实报：拉取后能力区全空）。宿主侧定案（源码+内置配置审计）：modelRules 的 `.*` catch-all 对所有模型显式设保守默认（text-only、json-schema/联网/中段系统全 false），**无协议级推导**、能力位必须逐模型证据；个人稀疏规则字段级覆盖合法。证据源三路：①目录一致性收割——同名模型多 provider 收录的歧义守卫改为「可加证据字段全命中一致才采纳」（modalities 收 inputFormat 含 PDF；tool_call 只采显式 false；structured_output 只采 true），mergedMeta 第三参最低优先级并入；②确认流能力实测（caps 标志显式携带才跑，仅 chat-completions、仅正证据 2xx 写 true、4xx/网络失败不写保守默认）：图片 content part / response_format json_schema / 对话中 system 消息三项 6s 探测（2026-11-09 真实中转实测三项可判定；PDF 的 OpenAI wire type:"file" 部分中转不认故 PDF 只走目录；视频/音频/联网搜索无廉价如实验证不探测），写目标与 v311 同款双路径（已存在规则合并 properties 叶子且用户显式 false 不覆盖；未落盘写 fetchCache 由 applyModels 落盘）；③弹窗行内徽标（图/PDF/JSON）+ 绿字披露「能力匹配：图片/结构化输出/中段系统消息」；探测兜底 65s 放宽 90s
     * → v313 工具历史回灌探测（用户实报：配置就绪后真实对话 Turn execution failed 400001——实弹二分定位为 OpenHub 中转全部 Gemini 系通道（3.5/3.7/3.8，流式与否）拒收 assistant tool_calls + role:tool 历史形状（C4-C7 全变体 400），与插件写入无关（裸形状同样拒），Anthropic 线同病；工具结果折进 user 消息反而 200（Gemini 原生映射）；同站 qwen3.8-max 正常=通道级缺陷。宿主侧无配置解（supportsToolCall:false 会令宿主对带工具请求直接报错更糟），落为警告性质：确认流第 4 项 6s 探测发最小工具历史形状，4xx 确定性拒绝才警告（超时/网络/5xx 不定不警），琥珀 .zu-mp-warn 披露「代理任务在工具轮次会失败，纯对话可用」，绝不写任何配置位，结论按拉取会话 fetchCache 去重（裸探测无会话不去重）
     * → v314 规格补全（用户实报 maxOutputTokens 89642 超上游 65536 上限 400）：宿主预算链定案——wire 输出预算 baseline=已解析 optionSpecs.maxOutputTokens.max（未写=内置 catch-all 128000），预轮 cap=min(baseline, 窗口−用量−1000) 只下调不设上限（model-token-limits.ts resolveModelStepMaxOutputTokens），超 spec.max 是宿主侧硬拒绝非钳制——所以「不写输出上限规格」会让请求预算完全脱缰。applyModels 是 append-only：先添加的模型在目录证据迟到时永远拿不到写实，v314 在确认流探测路径用拉取会话元数据补「缺失」键（properties.contextWindow / optionSpecs.maxOutputTokens.max，绝不覆盖已写数值、带 map 自洽结构不动、applyBusy 写闸），绿字披露「规格补全：输出上限/上下文窗口」；当日已手修用户配置 max=65536（上游 400 报错自证上限，中转 max_tokens=65536 实测 200）；收口审查补齐：禁止凭据重定向并按实际 key 脱敏、供应商来源与档位 CAS 守卫、缓存身份绑定及已验证路径迁移、自定义 map 不猜测、供应商显式能力优先且 false 保留、修复后补规格、工具限流不误警告、确认单批互斥和逐项强制添加、关键披露停留至再次确认、关窗清理等待与模块 dispose 失效
     * → v315 「原作者」悬停提示被滚动区顶缘裁剪修复（用户实报截图：气泡向上弹、只露底边一线）——cap 内触发点（原作者/自定义短语模式切换）气泡翻到触发元素下方 `bottom:auto;top:calc(100% + 6px)`，右对齐保留；cap 贴 .zu-settings-body（overflow:auto）顶缘是根因；向下弹常规布局落进分区卡片区域可见，纯 CSS 无视口碰撞翻转、cap 滚动至贴滚动区底缘时对称受限（v310 .zu-mp 左弹先例同款取舍）
     * → v316 「压缩上下文」按钮视格重做（用户规格）：全宽 40px 胶囊、无边框、中性深灰半透明底（暗色=白叠加 6.5%/hover 10%/active 14%，浅色=黑叠加 5%/8%/12%，html.dark 分组自动跟随明暗与 zai 主题）、13px/600 文字（字号走 --ui-font-size 令牌 calc(-1px)，随宿主界面字号缩放）+ 18px 收缩双箭头 SVG（currentColor，flex+gap 8px 图文整体居中、nowrap）、focus-visible 焦点环（宿主无 --color-focus-ring 走 fallback）与 :disabled 半透明；reduced-motion 组整体移到全部受控规则之后（@media 不增特异性，置于按钮 transition/弹框 animation 基础规则之前会被同特异性后置规则压成死代码，review 实锤修复），弹框动画一并恢复实效；注入/判定/确认弹框/提交通道逻辑全不动
     * → v317 ⚙ 面板上层 body 级弹框内按下不再联动关闭设置面板（用户实报：词包「查看」弹框点遮罩/✕ 连设置一起关）——面板外点 mousedown 判定按 e.target 向上匹配弹框根类名（.zu-rot-pk-dlg/.zu-mp-ov）：遮罩关闭监听与面板判定同在 mousedown、target 阶段先执行并已把 rotPkDlg/mpModal 置 null，变量 contains 守卫对遮罩路径失效（✕ 走 click 判定故 contains 版已好、遮罩仍坏），closest 沿已 detach 的残留子树仍命中；弹框外点击照常关面板、无 closest 的 target 按弹框外处理
     * → v318 chip 字体切 sans（用户实报 Windows 上 chip 数字与中文大小不一，mac 无此问题，最终方案）：宿主 --font-mono 首选 ui-monospace——Windows 落到 Consolas（内置浏览器实测 13px 数字墨迹约 8px），中文回退 Microsoft YaHei UI（11~12px），条/chip/tooltip 内中文显大 ~40%；原生 UI 无此问题靠 sans 配对（Segoe 数字 10px + 雅黑 11~12px，配比 1.1）。缩放面路线三轮实机回退后整体废弃：ZuCJKFit CJK 面（90/82/76%；82% 真机像素测量实测配比仍 1.2 嫌数字小，76% 后数字锐利但配比失衡）与 ZuNumFit 数字面（ASCII 110%，实报数字边缘发虚——size-adjust 缩放路径光栅化比原生整数尺寸软，canvas 拉普拉斯方差实测低于原生面）全部删除。定稿=条/chip/tooltip 全部 30 处 mono font-family 换 var(--font-sans,…)+ 既有 tabular-nums 保留（含 01 模块 rateTip 内联 cssText 兜底，被 quotaTip/rstTip/tpsTip 整体复制）：Windows Segoe tnum 实测生效（13px 同 7 位任意数字恒 56.12px）数字刷新不抖宽，Segoe 数字 10px + 雅黑 11~12px 配比 1.1 与原生同源，零缩放零模糊零调参；mac SF Pro+苹方天然同构（用户实测无失衡），Linux system-ui tnum 未实机验收；⚙ mono 域（06 设置面板 .zu-src-field、.zu-mp-*、.zu-notes-* 与 05 rotator 编辑器 .zu-rot-*）仍走 mono 令牌
     * → v319 速度格数字与单位加距 4px（用户实报 "158.9t/s" 贴字，且「修改过程中对的、判定生效又变回去」——两条渲染路径只有一条有空格）：①实时桥路径 zuBarSpeedView text="… t/s" 有空格但切 sans 后 Segoe 空格 7.15px→~3.7px 视觉贴字，.zu-live 加 word-spacing:4px（用户实机逐档对比定稿）；②无桥 DB 回退路径 chipFace（07）数字直拼 '<span class="dim">t/s</span>' 根本无空格字符、word-spacing 对其无效——补空格后与①渲染一致；用户看到的「忽对忽错」=生成中走①、完成/无桥走②
     * → v320 「不在本地库」提示与 ⚙「数据库统计」注记不再写死 ~/.zcode 路径（issue #279：宿主 dataBaseDir 迁移后旧提示误导）：tooltip 改中性描述并指引重装/更新、⚙ 注记改「只读本地用量库（默认 ~/.zcode/...，跟随宿主 dataBaseDir 迁移）」；用量链 DB 路径解析本体在 zusage.py / token_rate.py / inject-main.cjs（非浮层），此为配套文案
     * → v321 速度格贴字真根因修复：`.zusage-root .it>span:not(.eb)` 的 inline-flex 把速度格也 flex 化，flex 剥离文本 item 尾随空格——数字态（数字+span.dim 两 item）空格 spaceW=0、v319 的 word-spacing 无效（CDP 实测墨迹间隙 0），状态词态单文本 item 不受影响故「动态对、停止贴」；选择器豁免 .zu-live（外部 flex item 布局块化等价、零变化），空格与 word-spacing:4px 恢复生效，间隔与动态态一致 ~7.7px
     * → v322 速度格 word-spacing 4px→2px（用户实机目测：7.7px 偏宽，收窄到 ~5.7px）
     * → v323 速度格 word-spacing 2px→1px（用户实机继续收窄：~4.7px）
     * → v324 完成态数字与 t/s 零间隔：chipFace 去除空格字符（7.7→5.7→4.7px 逐档后用户定稿 0）。动态态（单文本 "… t/s"）仍空格+word-spacing:1px ~4.7px；word-spacing 对完成态无空格文本不再生效（CSS 保留无害）
     * → v325 动态态 word-spacing 1px→4px（用户实机回定；完成态零间隔不受影响——无空格字符可加距）
     * → v326 数字与 t/s 间距改用 inline-flex+gap:5px+baseline：去除 word-spacing（用户实测调值无视觉变化——完成态无空格、动态态单文本）。动态态整条渲染（07 render live 分支）与原地更新（08）统一走 zuLiveFaceHtml 拆「数字+dim」两 item，gap 才有 item 可分；状态词态保持单文本。完成态 v324 曾零间隔，v326 起与动态态统一 5px（用户屏幕验证接受）；函数声明必须实例级（html(d) 分支块内是 Annex B 块级声明，live 分支 TypeError / 08 ReferenceError，实测 44 测试红）
     * → v327 V2 左卡标题行防破版（另一台机器实报截图：--ui-font-size≈20px 浅色主题下「最近18轮平均速度」截断+「思考中」竖排折行）：标题行需求宽随字号线性增长而卡内宽固定 184px（实测 14px 需 151.1 余量 33、ui≥17 必溢出），.zu-sv-root .zu-sl-sub 加 flex:0 0 auto+white-space:nowrap——状态词永不收缩竖排，溢出收缩由标题独享 ellipsis 降级；本机默认字号视觉零变化，CSS 契约断言锁定
     * → v328 宿主卡顿治理：流式期间插件在宿主渲染线程的工作量与会话文本量/历史轮数解耦——①turn-stats ingest 字符计数改无分配码点计数+按行缓存（原 Array.from(text).length 整串拆数组，单次 0.35→4.1ms 且跑在宿主 store 通知链内，现 0.02→0.4ms）；②spdUnpack 按 speed_history 引用 WeakMap 缓存（6000 轮单次 ~5ms，占速度卡生成 95%）；③updateLive 快路径未悬停本格不再每拍白建整张 V2 速度卡（只记 view 标失鲜，drawTip 打开瞬间 liveTipRefresh 补建，兜底 1s 保鲜；悬停仍每拍）；④非 live 会话数据帧未变时 500ms 内心跳不重复整条 render（原每 100ms 全量重建 tooltip 串+五个 enhance*）；⑤轮播主开关关闭态 65ms 帧步降为 1s（仅剩遗留 DOM 还原的整文档查询）
     * → v329 修复项目累计 tooltip 点击「查看全部模型」异常收起与同模型大小写重复：①根因=按钮未在 pointerdown/mousedown 阶段阻止默认/冒泡，且 hideTip 1.2s 保活因 mouseInBar=false 被绕过导致 left-bar 误杀 tooltip；在 pointerdown/mousedown 增加对 .zu-pj-more 的委托与阻止默认行为，hideTip/tipLeaveAt/mousemove 硬保活 1.2s 不受 mouseInBar 干扰；②zusage.py 聚合与计费统一对 model_id 大小写归一化（优先保留大写/官方名，合并同模型如 GLM-5.3 与 glm-5.3，费用累加不漏）。
     * → v330 宿主 3.18.0 loading 行结构适配：①chat-loading 行 label 类由 .zcode-loading-label 换成 .animated-gradient-text、spinner 图标位由 span.grid 换成带 data-chat-loading-icon 属性的 span（.font-mono 耗时格未变），轮播挂载/还原选择器双兼容（chatLoadingLabelOf/chatLoadingPixelGridOf，旧结构优先），label 未命中时不再隐藏宿主耗时格（宿主再改结构时退化为保留原生计时）；②「我方最后写入」基准由模块级单例改挂 label 自身 data-zu-last-text 属性，修多个 loading 行并存（多分栏并发请求）时后处理行的宿主文案快照被词组污染；③「拉取模型」选中套餐源而列表暂不含它（套餐 token 的解密密钥异步到位）时重问一次、仍没有则提示凭据暂不可用，不再落到「只有一个供应商就用它」而改投别的供应商；⚙ 额度披露文案补充钥匙串密钥的读取。
     * → v331 项目累计 Tooltip 双范围统计：zusage 新增 _all_projects_usage 全库聚合（归属单元=会话、parent 链取根环守卫、项目键=(project_id,归一化目录) 承 issue #248、未归属单列桶、totals==Σ projects 对账；桌面快照链顶层 all_projects，serve/桌面 json 带、CLI/MCP/远端子查询不带；_PROJ_CACHE 水位缓存，实测 2.6GB 库 ~210ms/次）；渲染端头部右上「当前项目/全部项目」双 Tab 替代范围胶囊（低对比选中对齐 v282，pointerdown 同步重编+click 幂等吞掉，归属键变化重置），输入格新增「含缓存」副行（cache_read 原值、同「含思考」层级、两模式同规则），全部项目模式新增四列项目明细表（模型明细之前、默认前 5、projTipProjExpanded 独立展开、未归属显本地化文案、名称转义+title 目录、截断 500 提示、空态不渲染表头），缺帧显「全部项目统计暂不可用」不借当前项目冒充。
     * → v332 工作流支持：zusage 把 sess_dwf-*（宿主动态工作流子代理，query_source='workflow_child'）归入子代理类——sub.list/明细/费用/速率聚合四处 query_source 门扩展、is_sub+sub_kind 字段、任务名从 dwf_actor.name 反查、快照池分桶防挤占主会话 top-6、_sub_item 下发 tps_out/tps_gen 速率分量；渲染端在会话流工作流卡（workflow-card data-workflow-run-id）注入 .zu-wfrun 汇总 chip（token 合计 + Σout÷Σgen 完成态聚合速率 + DOM 实时运行状态，悬停出逐执行者 tooltip，复用 subTip 浮层与委托监听），⚙ 新增「工作流卡汇总」开关；08 分片顺手去除 v176 以来整段重复定义的子代理 chip 块（两份 138 行逐字节相同，行为不变）。
     * → v333 智能体后台运行的状态同步：后台智能体（AgentProfile 后台子代理）会话身份与前台子代理同构（sess_subagent_* / query_source='subagent'），DB 统计链天然覆盖零改动；修复实时面缺口——①运行中子代理集合在消费侧并入桥快照 backgroundWorks（kind='subagent' status='running'，事件驱动 state 键、窗口无关）补给，后台智能体把启动行滚出父会话 60 行窗口后槽位估算与「子代理运行中 ×N」计数不再丢失；②宿主状态面板 Agents 分区行（v4-running-subagent-item + data-child-session-id）注入 .zu-substat 速率 chip（槽位估算→「估 X t/s」、tps_avg 回填、无数据显「运行中」，tooltip 复用 subRowTipHTML 与 subTip 委托），render 尾部 + heavy 双对账点，共用 subRate 开关。
     * → v334 审查修复批（review-fix-merge 四路并行审查）：①zusage latest 候选与 CLI current 排除工作流 actor 会话（run 进行中多个 actor 轮流活跃会把顶层 session/current 顶成 run 视角，此前分桶注释声称已防而 latest/current 实未防）；②renderSubAgentRows 关门收浮层条件收窄到 .zu-subrate——原宽条件在 subRate 关 + wfChip 开时把悬停中的 .zu-wfrun/.zu-substat tooltip 每拍杀掉（闪烁）；③dispose 摘净链与 00 启动自清列表补 .zu-wfrun/.zu-substat（pane 回收后 chip 冻结 + 死实例 tooltip）；④renderWorkflowCards 不满足渲染条件的卡摘旧 chip（run 失败后「运行中」残留）+ tooltip 数据包每拍重写（requests/actor 名不进 sig 的打开瞬间新鲜度）+ 状态行去内层 ttEsc 防双重转义；⑤subRunningList 加快照 sessionId 校验（切会话一拍内不并入上一会话后台清单）；⑥substat「运行中」兜底态独立 run tooltip 口径 + chip 回位守卫 + 用例钉住 3s 新鲜度门与工作流卡防漂移负向夹具；⑦zusage _TASK_CACHE 失效键补 dwf_actor 维度（动态新建 actor 名字有界丢失）；⑧specs 与文档漂移同步（chip 面无状态点、开关持久化形态、CLI stdout 增量字段措辞、补给槽位优先级取舍）。
     * → v335 第二轮复审修复：①zusage 池分桶回归修复——v334 改 latest 候选时把 normal 桶误改 ranked[:6]（含普通子代理），恢复 normal=主会话独占、子代理/dwf 同入子代理桶（防挤占主会话 top-6 的 v332 语义）；②_TASK_CACHE 失效键改 greatest(time_created,time_updated) 覆盖纯改名；③renderWorkflowCards 的 runIds 收集循环对被宿主剥掉 runId 的卡也摘残留（空 runIds 早退前执行，wfChipStale 定义上移至循环前）；④测试设防：关门收窄行为锁（宽条件即红）、dispose/00 启动表三类 chip 源码契约、_TASK_CACHE astamp 失效用例、正常子代理不占 normal 桶用例；⑤spec §6.1 残留「运行中状态点」措辞清理。
     * → v337 后台智能体的主格速度关联：后台槽位经 backgroundWorks 补给在跑而主会话自身无实时轮（空闲/上一轮已完成）时，updateLive 合成 runningTool=Agent 态让速度格走既有子代理分支（「子代理运行中 · 估 X t/s」×N；槽位绑定中/思考期降级状态词），后台全部结束（槽位解绑）自动回落会话均——主格不再静态；主会话自己的轮在跑时优先原 stats（v87 合成分支先行）。
     * → v338 项目累计卡体验批（用户规格四连；v331 迭代）：①分区名并入首列表头（项目明细/模型明细=各自首列 th，独立标题行删除；工具调用·重试与截断注记降级为 .zu-pj-mnote 右对齐 note 行、仅有值时渲染，「按用量排序」占位删除——v331/v332 批已落基线，此处汇总声明）；②高度自下而上——切 Tab/展开明细的高度变化底边固定（projTipPrevBottom 基线 + projTipPositionGrowUp 反推 top，max-height 钳制保证 top≥8；首次弹出无基线回退原锚定，仅项目卡路径）；③表体视口帽——项目卡 .tbody 破共享 60vh 帽，覆写 max-height:calc(100vh-36px)=视口帽扣根纵向可达 chrome（上边框1+上内距10+下边框1），内容不超窗完整展示无内滚、超窗转表体内滚（其它统计卡维持 60vh）；④全部项目模式行四第一列=项目数量格（KPI folder 图标，计数=projects_total 截断前真实数或列表长度；费用可见三格 .zu-turn-kpis--trio 3 列网格、费用关退 --duo 两格）。
     * → v339 详情卡点击空白/Esc 关闭（issue #297）：document mousedown 捕获外点判定（tipOutsideDown）——target 落在自绘浮层本体/条面/设置面板/各弹框之外即收，主 tip cause="outside" 进 hideTip 硬保活窗白名单（v271/v329 的 1.2s 窗不再吞「点过 Tab 后点空白」；devKeepTip 常驻模式契约不变仍只认 Escape/齿轮/再点同格），额度/速率/重置卡/子代理行内/git chip tooltip 与费用说明/档位说明浮层一并收（柱体 Portal pointer-events:none 无需排除）；document keydown 冒泡全局 Escape 兜底（tipGlobalEsc）——焦点在 body 时既有元素级 Esc 链收不到，此处一次收一个且不 preventDefault/stopPropagation 不吞宿主语义，冒泡挂载保住 tip 内「先收档位说明不关卡」分层。
     * → v340 心跳不再深拷贝整窗快照（issue #309，长会话卡顿；规格 specs/perf-lag-reduction.md 规则 10–12）：桥 v2 的 getState() 每次都是整窗深拷贝（本机 374 行 ≈1ms，报告者 6868 行 ≈86ms），而 100ms 心跳里 bridgeTick 健康检查与 updateLive→subRunningList 每拍各读一次（无 stats 时「思考中」合成再读一次）、每次 store 通知还有 subscribeStore 与 overlay 回调各读一次，v2 桥下 ≥20 次整窗拷贝/秒。三处修复且与桥代际无关（v2/v3 均有效）：①心跳经 handleSnapshot 读 handle 上的快照记录（通知回调写入，超 SNAP_FRESH_MS=2s 才回源一次并兼作 store 关闭/换代探活，时钟回拨按陈旧）；②turn-stats.js subscribeStore 把本次已读 state 传给 changed(state)，回调不再二读；③通知处理按实测成本自适应合并（上次处理 ≥8ms 时间隔 min(1s, cost×9)，占比 ≤~10%，尾部定时器归订阅持有、退订即清；廉价会话逐字不变）。pane 切会话仍由 handle.sid/sideKey 即时重绑；不改桥模板与 BRIDGE_GEN（冷路径）。
     * → v341 issue #309 复审补修：子代理槽位通知回调复用 changed(state) 不再二读；通知处理同步分支作废迟到的尾部定时器；全局 setTimeout/clearTimeout 缺席时不抛进宿主通知链（退回同步处理）；订正「窗口恒 60 行」旧注释（reducer 增量不截）。
     * → v342 ⚙ 面板底栏「反馈问题」左侧新增「联系我」按钮：点击经 openMpShell 复用 .zu-mp-ov 弹窗外壳（收窄 .zu-ct-ov 卡宽）展示维护者微信二维码远程直链（http 直链经实测可用；https 不可达；宿主渲染页 file:// 无混合内容拦截），加载失败隐藏图片换文字兜底；Esc/遮罩/✕ 关闭沿用壳协议，外部点击豁免走既有 .zu-mp-ov 白名单。随批修复既有潜在缺陷：openMpShell 系自有弹层被 modalOpen（v62）误判宿主模态——body 直挂全屏遮罩+内部 role=dialog 完整命中两层判定 ⇒ track 收条连带 closeSettings（用户实报：点「联系我」/关弹框后设置面板被关）；modalOpen 两层扫描与 isOwnOverlay 豁免清单补 .zu-mp-ov/.zu-rot-pk-dlg/.zu-compact-dlg，宿主真模态判定不变。复审补修：.zu-ct-img 补 [hidden] 显式隐藏（作者 display:block 压过 UA [hidden]，同 .zu-update-progress 先例）；mp 壳 Esc 升捕获相+stopPropagation 对齐 rotPkKey 协议（焦点在面板内按 Esc 曾关面板留弹窗）；error 守卫改 isConnected；img 补宽高属性防加载回流；09 面板外点白名单补 .zu-compact-dlg；⚙ 联网边界披露「联系我」图床拉图。
     * → v343 turn-text 回推诊断计数（issue #321「生成时长缺失，暂不显示速率」每轮常驻且零可观测）：完成态占位行的速率来自数据库富文本回推（token_rate.py --turn --current），此前回推失败全静默——空交付不区分「主进程没回（旧冷文件/通道断）」与「Python spawn 失败、15s 超时、非零退出」及「库没追上」。渲染端新增页面存活期单调计数 rt（sent、ok、empty、miss、stale，空交付原因细分 spawn/timeout/pyerr）随 FATAL.det.rt 落 diag-*.json；miss=请求 20s 无回执（略大于主进程 15s 超时），stale=未匹配在途请求的设计内淘汰回执；主进程空交付带原因标签属 inject-main.cjs 冷文件改动，需完全重启才细分，旧主进程回退落 empty 桶。
     * → v344 增强提示词按钮：模型 chip（chat-model-select-trigger，空配置「管理模型」分支同名）左侧 ✦ 按钮，chip 缺位回退用量圆环左侧；点击读 composer 草稿（__zcodeLexicalInputE2E，Lexical 直写 DOM 不进 EditorState 的唯一官方写通道）经 pluginRequest("prompt-enhance") 主进程按会话模型凭据（v4-model-config 实时选择优先、快照 last 兜底）一次性非流式改写后回填前重读草稿比对防覆盖用户编辑，再以 setText 替换，20 秒内按钮变撤销态恢复原文；增强中忽略再点（主进程 60s 超时 + 渲染端 75s 兜底）；警示态 4s 自愈（空草稿/模型未识别/失败原因/冲突）。实现落 model-puller.cjs enhanceText（三协议非流式 POST、套餐源 planTokenOf 解密、api-key 型自定义供应商、错误摘录脱敏）+ inject-main 白名单三动作（prompt-enhance / prompt-enhance-cancel 取消 / enhance 开关，enhance_enabled 缺省开显式 false 关、推送面 enhanceEnabled）+ ⚙ 面板「回答统计」分区开关行（v405 迁入「提示词增强」分区顶部）。增强中再点按钮=取消在途请求；主进程不认识新动作的旧版本回 unknown action，按钮按失败警示不挂起。
     * → v345 issue #327 回答末尾统计行逐拍消失/重现加固：scanDeterministicLines 在 owner 令牌取不到的单拍里对已验证归属的行整块 remove 且当拍 continue 不重建，令牌逐拍抖动即呈约 0.5s 一档的亮灭、块高归零下方内容跳动。现对「证据缺席」型空令牌（owner 无归属实例 / sid 实例暂无会话）且行仍属同一 tid（新增 __zuDetTid）宽限：连续 3 拍且跨过 1s 才撤（拍数防回执爆发耗尽、墙钟防后台节流拉长，同一扫描内多 box 命中同一行只计一次，时钟回拨视为到期，恢复一拍清零）；scope 与 sid 不符或侧聊远端（属于别的会话的反证）、归属换成另一个有效令牌（SID/scope 切换）、无 __zuDetOwner/__zuDetTid 的遗留行仍即时撤，fail-closed 对这些情形不松动。带行 box 令牌为空的原因拍数（owner/sid/scope）、宽限放行数 grace、空令牌撤行数 removed、非空令牌换代撤旧数 swap 与本代起算时刻 since 累计进 FATAL.det.nullOwner 随 diag 落盘，供报告者回传定位是哪个写入方在抖动。未证因果：本机复现不了，宽限属加固而非已确认根因的修复。
     * → v346 手机远控中继（mobile-relay.md（git 历史）、mobile-userscript-build.md（git 历史））：asar 双段注入（stash 捕获宿主 relayProtocol 合法 send 入口，seq/ack/分片全归宿主协议栈；uplink 钩子包裹 onRawTransportPayload，带 zuUp 标记的手机上行帧在 acceptPayload 严格 seq 校验前被消费）；按宿主报告的 mobileTaskView 精确 target 推送完整快照；触发模型与桌面同源（DB 写入 fs.watch 300ms 去抖事件驱动 + 30s 兜底心跳 + config.activity_min_ms 同一限频），手机上行配置达成消费门控（clientReady）后才查库推送、按 zusage3.show 裁剪 chips；油猴接收端改为编译产物（src/mobile 分片 + 桌面 06/07 锚点提取构建，一次产出正式/调试双版本，锚点缺失构建报错）
     * → v347 状态轮播附加工作时长与悬停提示（status-rotator-work-duration.md（git 历史）；性能预算 specs/perf-lag-reduction.md 规则 17）：①appendWorkDuration 开关（默认 true、显式 false 保留，存 zusage3.rotator2）开启且 labelSource=phrases 时在 loading 行 label 后追加宿主同款「工作中 X 分 X 秒」兄弟 span（.zu-rotator-elapsed，格式逐句对齐宿主 formatConversationWorkDuration：max(1,round(ms/1000)) 拆天/时/分/秒非零入列至多两段、中文值与单位间空格；起点锚 turnHeader.startedAt 与宿主折叠头计时逐秒一致，宿主文案节点在虚拟滚动内无生产 API 故自算）；②悬停纯 CSS tooltip（data-tip + zu-rot-livetip 伪元素，内容同款文案）独立于开关①恒随轮播，零监听零布局读取，气泡静态 pointer-events:none 防偷 hover 抖动；③写入纪律（规则 17）：span 判位 nextElementSibling O(1) 零新增文档级查询、textContent/data-tip/classList 带比较前置判断按整型秒门控（同秒内 tick 零 DOM 写、每行至多 1 写/秒，不在打字机 15Hz 写流上叠加），文案缓存挂 rotatorRuntime 随热重载换代，restore 名单并入既有 querySelectorAll 选择器串；④⚙ 面板「追加工作时长」checkbox（.zu-rot-append-duration，启用行之后）走既有 setCb/change 尾缀统一保存链，底部预览卡不联动；⑤两轮用户实报修复——文字隐形根因=宿主 gradient label 的 -webkit-text-fill-color:transparent 是继承属性压过规则 color 使气泡文字全透明（CDP computed 实证，pointer-events 实测 auto 排除禁点），气泡显式重置 -webkit-text-fill-color:var(--color-tooltip-foreground) 堵继承；红色泛光根因=宿主 label 自带 filter:drop-shadow(rgba(255,0,85,.45) 辉光)（255,0,85=宿主渐变首色，shimmer 固有）不继承但作用整棵子树，气泡作为 label 伪元素子盒被整体泛光——data-tip/类改挂行容器 [data-testid="chat-loading"] 脱离作用域，label 旧代际属性每拍清退防热重载双气泡，还原名单行级摘除；样式对齐宿主原生 TooltipContent 视格（asar 实证 rounded-lg border-border bg-tooltip px-3 py-1.5 text-ui-sm，原生即无阴影——用户点名去阴影）：去 box-shadow、--color-tooltip/--color-tooltip-foreground 反色变量、var(--color-border) 边框、圆角 8px、padding 6px 12px。
     * → v348 速度与统计浮层适配大字号（speed-tooltip-adaptive-layout.md（git 历史）、stat-tooltip-large-text.md（git 历史）；开发早于 v347、晚于其合入，代际号按合入时间线顺延取 v348）：①速度卡 spdFitTip（02 分片）——固定 760×300 改 CSS 变量驱动（--zu-sv-width/--zu-sv-height/--zu-sv-left-width 注入 tip，未设置时 fallback 精确回落旧值），字号异常增大先按 14px 基准整体 zoom（下限 0.8），只按筛选栏/左卡量尺寸不读图表横滚内容，空间不足再按内容扩高（>300 加 12px 呼吸间距）并经 tip 纵滚到达，视口变化经既有定位周期 reset 重算、字号变化留待下次重建经 previous（__zuSpeedSize，含 font）失效重算，同视口同字号内 previous 防悬停中逐拍重建的尺寸抖动；②统计/模型名 fitModelNames（02 分片）——.zu-model-fit 按实际宽度缩字号至不低于 10px、仍放不下保留省略+title 全名，接入速度卡/统计卡模型表/项目卡/fxTip/子代理浮层（子代理浮层 td 补 max-width 帽让 fit 在表级溢出档生效）；③统计卡「输入」标签 .zu-kpi-label nowrap + .zu-stat-k flex-wrap（07 分片），命中率徽标允许换行不重叠；④多柱（n≥10）柱组 .zu-sv-bars--spread 均匀铺满、柱宽不拉粗（部分恢复 v273⑤ 废止的 space-between，仅多柱档）；⑤图表横滚位置 __zuChartScroll 关闭时捕获/重开同键回填（修隐藏态 scrollLeft 恒 0），root overflow:visible + tip overflow-y:auto、wheel 到边放行默认滚动，键盘 Tab 进滚动明细区（role=region）+Shift+Tab 归还；QA 门 ZU_GEOMETRY_ONLY（tests/speed-tooltip-host）覆盖 14/17/20px 字号与重叠断言。
     * → v349 宿主定时器慢拍缓释（issue #342，性能预算 specs/perf-lag-reduction.md 规则 18）：报告者（Windows/内置浏览器面板活动期）只读定时器归因记录到 bridgeTick 51–93ms、heavy 55–75ms、coordinator 54–63ms、flush 55–92ms 单拍——规则 10–12 后正常拍已 <5ms，慢拍=正常工作被宿主主线程争用拉长 + 长窗口会话 2s 回源一次的整窗深拷贝（≈86ms/次）。两处自适应缓释，只在实测单拍超预算时介入、廉价环境逐字不变：①handleSnapshot 回源实测 ≥8ms（规则 12 同阈值，perfMs=performance.now 优先缺位回退 Date.now）时本 handle 新鲜窗逐档退避 2s→4s→8s（h.freshMul），<8ms 立即回 1 档，影响面仅静默期思考合成 phase/后台清单与探活的陈旧上限 ≤8s（「已观察 Xs」走字按 bornAt 推进不受影响）；②heavy/coordinator 600ms 对账单拍 ≥16ms（含界）时跳拍（lvl∈{0..3} 每实跑升档后封顶、跳拍窗 600×lvl 右开；lvl=1 稳态不跳拍只吸收「前拍拉长后拍准点」尖峰，稳态有效降频自 1.2s 起、封顶 1.8s），<16ms 立即回 600ms（heavyLvl/heavyRunAt 实例闭包、coordLvl/coordRunAt 协调器闭包，setInterval 拓扑与 dispose 不变），降频期最坏影响 chip 兜回/pane 自藏延迟 ≤1.8s。诊断随 diag-*.json 新增 snapSrcMs/heavyCost/coordCost 三个数值字段供报告者归因。有意不做：bridgeTick 100ms 不降频（规则 1 跟手契约）、flush 已有 ≤10% 占空比上界、visibilityState 门控无增益（隐藏窗 Chromium 本就降到 ≈1Hz，报告者场景宿主窗口可见）。
     * → v350 增强历史「查看全部」浮层表格版视觉修复（prompt-enhance.md（git 历史） 契约更新）：①高度自适应——面板 height:auto + max-height min(85dvh,760px)（内联与 CSS 双写），去掉固定 height:min(640px,80vh) 与表区 flex:1 1 auto 撑满，数据少时内容自然撑开、多时表区独立滚动，单页/空态不渲染分页页脚；②Header 左右分组——左=图标+标题+总数徽标，右=清空记录（图标文字横排、hover 危险色）+关闭按钮（32×32 命中、EH_ICON.close，Escape 同效）；③筛选行——搜索框带图标弹性填充（flex:1 1 240px、placeholder 完整），四个筛选器统一 34px 高/圆角/边框（来源 112/供应商 150/模型 140/时间 118px）；④表格对齐——表头与行共用 <colgroup> 列宽（chev 32px/来源 56px/操作 64px 固定 + 百分比弹性列，table-layout:fixed），去掉按 td 类的宽度声明；⑤供应商友好名——EH_PLAN_LABELS 内置 6 个套餐 id→显示名映射（与 model-puller PLAN_SOURCES 同源），表格/详情/筛选下拉显示友好名，title 悬浮完整原始 id，非套餐 id 原样不虚构；⑥展开详情——三栏 minmax(0,.85fr)/minmax(0,1.5fr)/minmax(0,1.5fr)（≈22/39/39），增强正文棕色背景改中性卡色+边框，正文 max-height 240px 内滚、详情块不再二次限高，元信息标签 11px/值 12px 行距 7px、长模型名 overflow-wrap:anywhere；⑦响应式——面板 container-type:inline-size，按面板实际宽度渲染时列裁剪（<900px 合并供应商/模型列、<640px 再隐摘要列，colspan 同步 10/9/7），容器查询 <900px 详情转两栏+元信息横排、<640px 详情纵向，resize 期间 150ms debounce 重排版（监听随关闭移除）；⑧行为修复——ehFullCache 补显式 var 声明（原隐式全局）、enhance-history-add 同步失效全量缓存、复制按钮统一按记录 id 定位（详情行经 detail-row 前一行）+check 反馈，删除死代码（重复 delete/copy 分支、无 data-expand 按钮），摘要列 title 悬浮全文（去 JS 60 字截断，CSS ellipsis 承担）。同批追加：⑫筛选下拉自绘箭头（appearance:none + data-URI 背景统一，右距 10px 与文字左距对称，原生箭头贴边且各端不一致）；⑬面板 min-height 60vh（用户口径：数据少时面板不显矮，上限仍 min(85dvh,760px)）；⑭关闭按钮 margin-right:-8px 收紧贴右上（icon 距面板右缘 12px）；⑮排序箭头 svg 显式 display:inline-block（宿主全局 svg 块化样式把 th 裸 svg 挤到第二行，按钮内图标被 inline-flex 吸收无此症）；⑯展开详情来源/Token/时间/耗时四对合并为三栏下方一行元信息（分隔线横排，左栏只留供应商/模型，minmax(0,.85fr) 栏宽放不下四对才上移全宽）；⑰确认类交互统一 zuConfirm 自绘弹框（复用压缩确认 .zu-compact-dlg 全套外壳样式，替换 overlay 全部 6 处 window.confirm：增强历史删除/清空 ×4 + 设置页移除 Key/重载丢弃修改 ×2；Esc/遮罩/Enter 协议同压缩弹框，规则沉淀 overlay-ui.md §4）。⑱增强历史双入口设置按钮（用户 2026-11-15 点名）：悬停面板 footer 与全量面板 header 右上新增「设置」（EH_ICON.gear 齿轮 + .zu-eh-cfg 同清空按钮外形中性 hover），点击经 openEnhanceSettings 复用齿轮官方完整开启路径（gear.click）+ activateSettingsSec("enhance-provider")，与增强按钮右键同款。⑳增强 Provider 分区 footer（状态+重新载入/保存按钮）改 sticky 吸底（用户 2026-11-15：矮屏用户不知道要滚到底部才能保存）——position:sticky bottom:-20px（负值补偿 .zu-settings-body 底 padding 20px 使视觉贴面板底缘）+ 水平负 margin=body padding clamp 值盖满面板宽 + 实色背景 var(--color-card) 防透出 + 上阴影分层；滚到底时回到自然位置，其他分区不受影响（.zu-ep-footer 类名仅该分区使用）。㉑修复重开面板误报「配置未保存」（用户实报）：保存成功回调只更新了 epSavedRevision 未刷新 epSavedFormJson 基准，重开面板 epSyncDirtyStatus 用旧基准比对恒脏——保存成功（含移除 Key）即以当前表单 JSON 为新已保存基准；保存失败/其他窗口 conflict 保留旧基准（脏标记语义不变）。⑲删除「撤销增强，恢复原文」状态（用户拍板去掉该展示）：应用成功（写入确认）后按钮直接回 idle，不再有 20s 撤销窗/撤销点击/自愈守卫（ENHANCE_UNDO_MS、ENH_SVG_UNDO、enhanceEnhanced/State、undo 点击分支与 heavy 对账块全拆），聊天历史采集时机不变（应用成功即记录）；回填前的会话与草稿比对守卫保留。独立 review 三修（2026-11-15）：⑨修复排序列点击不可达（th 非 button，data-sort 判断提到 button 判空前——首版表格即坏未报过）；⑩删除改缓存就地滤除+res.ok 门控+小浮层缓存失效（原 cache 置 null 后 build 清空整表，直到重开才恢复），失败删除不清表；⑪cssText 复制补 bottom:auto（小浮层动态 bottom 残留会把 fixed 面板高度压死，悬停→查看全部主路径必现）+disposeOverlay 摘除面板 keydown/resize 监听+两 handler 热更 stale 自卫+搜索 debounce 改模块级随关闭清理+首开「正在读取历史…」占位防闪白+sticky 表头（长列表滚动表头常驻，box-shadow 补 collapse 边框）。
     * → v351 状态轮播词库同步上游 01Virex/dsh-status-rotator（PR #179/#181/#184/#186/#188，仅 04-rotator-builtin-packs.js 数据）：community +3（「用户特么的…」thinking、「正在驾驶EVA~~…」「听见你说~…」running；#184 的 4 条已在存量）、internet-memes +4 相（「token来！！token来！！token来！！…」thinking/running/long 三相 + 「正在创作隐晦物品…」running）；star-ask 与上游一致未动；star-route 不随上游（用户拍板取本项目星标者）：GitHub 152 人 + GitCode 镜像 2 人 = 154 人，zh/en 镜像 308 条，替换过期旧快照 134 人，包头注明名单来源（两端 stargazers API）与刷新方式。范围外漂移保留：western-ai GPT-7 文案、coding/slacking/daily 的 weight 对象在本地转纯字符串（本项目不支持权重对象）。无增删包，ZU_ROTATOR_PACK_META 与 enabledPacks 种子不动。
     * → v352 状态栏项目排序、优先级与自动折叠：①数据模型 zusage3.barOrder（数组白名单归一：非法剔除/去重/缺项按 ZU_BAR_KEYS 补尾）+ zusage3.barPriority（high|normal|low 枚举，非法回缺省；缺省按设计稿 速度/本轮=高、会话/今日/项目=普通、工具/子代理=低）；排序决定显示序、优先级决定折叠序，两字段独立、定向写（persistBarOrder/persistBarPriority 不搭全量 persist，防跨窗口互覆），storage 监听对两键归一化回读同步。②条面排序：html() 每格带 data-zu-key（remote/not_local=system 恒置顶），经 zuBarSortItems 按用户序重排，tips 与 .it 下标对应不变。③自动折叠（仅 default 档）：真实布局测量 scrollWidth>clientWidth+1；折叠序=zuBarFoldOrder 纯函数（低先收、同级右先收；system 与 speed 不折叠——speed 是设计稿「固定（始终显示）」语义，有有效数据才渲染，不伪造 0）；宽/字号(含 font-family)/优先级签名+foldDirty 门控重算，每帧另测一次溢出探测流式内容变宽；恢复带 24px 迟滞带防阈值震荡；折叠集变化关菜单并收锚定 tip，折叠格 data-zu-folded display:none，sep 同步隐藏，全折仍超宽 .zu-clip 渐隐兜底；「···」入口带折叠计数，data-zu-visible 门控显隐。④「···」菜单（body 级 .zu-more-panel，实例级闭包）：图标+格名(ZU_BAR_TITLES)+实时值（原地 textContent 同步，不整卡重建不抢焦点），点击=从活格现取 __tip 锚定 ⋯ 按钮弹原有 tooltip、sub 项开子代理浮层（pinned 可再点关闭）；键盘=打开焦点入首项、↑↓/Home/End 循环、Escape（按钮/菜单两处）关闭归还焦点；外点 pointerdown 捕获关闭；hideBar/dispose 摘除，boot 旧代清理串补 .zu-more-panel，no-drag 联合规则挂载。⑤设置页排序卡（.zu-layout-card 嵌套卡，barOrderSettingsHtml 单根输出整卡替换）：拖拽手柄 SVG+格图标(与条面同 path)+两行名称说明+显示开关(speed 行为「固定（始终显示）」徽标替代)+三段优先级 radio(高|普通|低，:has 选中柔和主题底+内描边，speed 锁高禁用)+↑↓ 键盘排序（disabled 边界焦点回退对向按钮，aria-live 播报）+重置；HTML5 DND 仅手柄行可拖、交互控件排除，dragover 高亮 prevRow 记忆；syncPanel 双回填（radio 态+行序漂移整卡重建）。⑥v66 分级收缩机制整体退役（shrink/fadeOn 死变量与三处恒空三目删除），窄宽行为由折叠接管；既有 8 个切片测试的沙箱补 zuBarSortItems/ZU_BAR_KEYS 桩，data-k 契约断言转运行时求值 barOrderSettingsHtml。
     * → v354 draft 会话增强放行（prompt-enhance.md（git 历史）；让位说明：运行目录 2026-11-16 00:19 已被并行会话先行占用 v356=排序卡布局重做（PR #349 线在途），本代跳号避免同号两义）：宿主新会话未发首条消息时 data-session-id="draft"（SessionPane `sessionId ?? "draft"`），归属链自 v90 起 draft 一律拒绝致增强按钮必报「未识别当前会话」；现 readPaneScope/readFiberPaneScope 加第 4 参 allowDraft（默认关，:112 fiber 兜底透传），仅增强链 enhanceCurrentScope 显式传 true 放行——发起身份键="draft"+workspace scope（scope 属性与 sessionId 无关），回填闸 draft→draft 一致放行、在途晋升（draft→真实 sid）走既有「会话已切换」丢弃；quota 上报/状态条/远端路由/getScope 等其余各处调用不传参行为不变，draft scope 绝不进上报链。主进程 prompt-enhance 链不消费 sid/scope，零改动。
     * → v355 增强历史悬停面板视口钳位（用户实报截图：多条卡片时面板顶缘越出窗口顶部，「最近增强记录」标题行被裁剪）：showEnhanceTip 原 bottom 锚定只保证底边间距、垂直零钳制，内容高超过按钮上方可用空间即顶部溢出。新增 placeEnhanceTip（ehRender 尾部接线，加载完成/清空/删除等高度变化后重钳）：按实测高三档放置——上方够→bottom 锚定（原行为）；上方不够而下方够（≥min(h,320)）→翻到按钮下方（zu-eh-flip：箭头 order:-1 移顶+border 翻向，v315 cap 翻转先例）；两侧都不够→上方贴边+钳 inline maxHeight 让 .zu-eh-scroll 内滚（flex:1 min-height:0 已就绪）。offsetHeight 桩环境缺席→0 恒走原分支，切片测试与既有行为不变。
     * → v356 系统状态一等显示格（issue #338）：①数据链——主进程新增 sysmon-client.cjs 热模块（CPU os.cpus() tick 差分、内存三平台口径 Linux /proc/meminfo+macOS vm_stat/sysctl+Windows os.totalmem/freemem、磁盘 fs.statfs+卷枚举 Linux /proc/self/mounts 白名单+macOS df -klP+Windows 盘符探测带超时、项目卷 st_dev 精确归卷），订阅制轮询（渲染端 pluginRequest sysmon-sub {want,cfg,projectPath}，want>0 才采样、末订阅停表），帧经 pushOnce 同款信任门推 window.__zusageSysmon；只推订阅窗口。②渲染端——ZU_BAR_KEYS 加 sysmon（第 8 格，缺省序补尾、show 默认关、优先级默认低），配置 zusage3.sysmonCfg 独立可校验模型（metrics/format/interval/disk 目标/阈值 clamp），纯函数 sysmonFaceHtml（full/compact/minimal 三面+阈值含等号判定+连续 2 拍预警确认/危险立即生效/回落 1 拍还原防抖）与 sysmonTipHtml（440px 结构化卡：CPU 整机使用率+Load、内存已用/总量+Wired/Swap、磁盘多卷表格项目卷高亮、动态阈值图例、过期注记；样式随内容内联 <style> zu-sys-* 前缀），条面格仅本地 scope 渲染（!d.remote && !d.not_local）。③自适应——format:"auto" 随窄宽档位映射（zu-tight→紧凑、zu-narrow→极简，档位切换钩子驱动 sysmonApplyFace 原地重绘，无新探针；显式档不自动改写，空间不足走既有折叠链）；折叠与「···」菜单由 ZU_BAR_TITLES 数据驱动自动纳入，菜单点击锚定 ⋯ 弹原格 tooltip。④精简模式——工具行 .zu-sysm chip（git chip 同款模板：防双挂复用/签名幂等/双 reapply/restore），收敛位 [锚][速率][git][sysmon]（git 兜回容忍 sysmon 收尾防拉锯），sysTip body 级浮层（gitTip 同款单例：签名幂等+保滚动+浅色档+Esc/离开/代际清理三链收起），点击=立即刷新（pluginRequest sysmon-refresh）+弹完整卡。⑤⚙ 设置——排序卡自动出现系统状态行（descs/icons 表同步），新增「系统状态」配置卡（显示内容/格式四选/双间隔/磁盘目标/预警开关+六阈值数字输入，双回填+panel 级 change 委托+真实数据预览行），zusage3.sysmonCfg 定向写+storage 跨窗同步（06 监听器新分支），boot 清理串补 .zu-sysm/.zusage-sysmon-tip；旧冷主进程无帧时格显 loading 态（—），无轮询无报错。
     * → v357 v1.5.19..HEAD 合并 PR 的 Windows 兼容性复审修复批（6 路 subagent 并行 review 收口；原拟 v354 与并行会话同号，rebase 让位顺延）：①折叠↔窄宽探针解耦——脱离布局探针克隆剥 data-zu-folded 后量未折叠自然宽，原样克隆让折叠格在探针里 display:none 把 fullWidth 量缩、shrink 档误判「完整宽装得下」随即反复展/折叠约 2Hz 震荡闪现（v352 探针写于折叠机制之前，两线串联时未教它剥折叠态）；②居右对齐 endlead 修正——dataset 驼峰键误写（zuEnd*Lead 大写 L 生成 data-zu-end-lead），与 CSS/清理的 data-zu-endlead 永不匹配，居右+首格折叠时剩余可见格被 space-between 摊满整条不右聚拢，统一为小写连字符拼法；③heavy/coordinator 跳拍门补时钟回拨守卫（负差值视为到期，防 NTP 步进/手动改时后 600×lvl 门恒真、对账冻结到墙钟追回；与 08 快照 age 门、v345 宽限的回拨口径一致）；④子代理浮层 positionSubPop 的 fitModelNames 补 __zuModelFitWidth 宽度门控（浮层打开期间逐帧强制布局读写，Windows 低配/高 DPI 帧预算紧；与 positionTip 同款，buildSubPop 重建归零重跑）；⑤增强回填读回校验换行归一（模型回包含 CRLF、宿主 E2E 桥读回规范化 LF 时逐字比对恒不等→每次误报「写回输入框失败或草稿已变化」且撤销窗不开）；⑥增强历史全量面板搜索 IME 修复——200ms debounce 整面板 innerHTML 重建会销毁聚焦搜索框：中文输入停顿即强制取消拼音组合、焦点打回 body、后续按键落进宿主草稿框；现组合期间（isComposing/委托 compositionstart 撤销待触发 debounce）挂起重建、compositionend 后同款 debounce 刷新、关面板复位 hold，重建后恢复焦点与光标位置；⑦Windows 增强供应商/历史落盘平台限制如实化——enhanceProviderView 增 platformLimited 字段，EP 分区不可用文案按平台区分（不再误导 Windows 用户「检查权限或重启 ZCode」），enhance-provider-save 主进程分支补 win32 对称早退门（models 分支已有；省一次必败 python 子进程），models/save 错误映射补 unsupported platform，「在本机保存增强历史」说明注明 Windows 仅本次运行内存；⑧速度卡 .zu-turn-models 补 ::-webkit-scrollbar 8px 窄条回退（scrollbar-width 需 Chromium 121+，旧宿主 Windows 经典滚动条约 17px 挤占表格；新 Chromium 忽略 webkit 伪元素双写无冲突）；同批契约顺手项：model-puller 1.2s 重试退避定时器补 unref（超时兜底定时器契约）；tests/test_config_transactions.py 增强供应商事务类按平台拆分跳过（update_enhance_provider 在 Windows 有意 fail-closed 恒 raise，原 4 例在 Windows 必红、CLI 用例拆出保留退出码传播覆盖）；scripts/install_workbuddy_plugin.py CLI 入口 stdout/stderr errors=replace（非 UTF-8 控制台打印登记文件生僻字符不再 UnicodeEncodeError）。矮窗钳高项已由并行 v355（placeEnhanceTip 三档放置）以更完善实现收口，本批不再重复。v353 空号由在途 PR #349（.zu-layout 排序卡重做）预留，按合入顺序后合者改号。
     * → v359 排序卡布局系统重做（原占 v353，后合两轮让位顺延：v353 空号留给主线批次、v358 被 PR #353 主进程段占用；真实宿主 CDP computed 实证根因=通用 .zu-settings label(0,1,1 后置)/label>span(0,1,2) 以同分或更高特异性压制排序卡单类规则：.zu-layout-ico 被 flex:1 拉成 129-167px 造成图标-名称大空白、prio label 被 padding:12px 14px 撑成 48px 高大格、body gap/align 被污染）：①全部 .zu-layout-* 规则加 .zu-settings 前缀升特异性（沿用 v144 radio/EP 分区/轮播 05:849 先例），对抗属性逐条显式声明不靠继承巧合，无 !important；②行布局改 Grid 五列（手柄 10px|信息组 minmax(0,1fr)|显示开关或固定徽标|优先级|排序钮），全部子项显式 grid 坐标免疫通用 checkbox order:2 重排，min-height:52 只托底不封顶；③名称区 label for/id（zu-show-<slot>-<key>）与开关显式关联（点名称即切换语义保留，speed 行无开关改 div），开关移出 label 独立成列纵向对齐；④「固定（始终显示）」徽标精简为「固定」胶囊（完整语义移 title），图标补显式 11px 尺寸（宿主 svg 块化防护）；⑤三段优先级选中态改 10% 主题 tint 无描边（废止 16%+inset 亮框）、分段 flex 等宽+min-height:24 防大字号垂直裁切（20px 实测裁切修复）、选中交界隐分隔线；⑥↑↓ 换 SVG 带杆箭头（规避 U+2191/93 Windows 字形偏差）26px、disabled .35；⑦容器查询降级：卡片 container-name:zu-layout，≤440px 两行排布（prio 左下/↑↓ 右下），容器宽度不随 nav rail 折叠误判；⑧turn 行说明文案过期修正（首字延迟已随 v211 移除）；⑨重置按钮 title 注明还原范围。配套：09 applyLayoutOrder 置 foldDirty（折叠候选序与排序变更联动，消同窗/跨窗不对称）；测试结构锁+级联锁更新。独立 review 修复批（合入前复审）：级联锁断言重写（原 lookbehind 正则 `\\.` 双重转义恒真、对本 PR 要防的前缀剥除变异全绿——改为穷举规则头回溯选择器段（逗号分段）查 .zu-settings 前缀 + 正反自证桩）；结构锁补 Grid 五列模板与子项坐标 token（此前列数/坐标变异零覆盖）；.zu-layout-card 补 .zu-settings 前缀（唯一裸规则，使「全部前缀化」声明为真）；speed 固定徽标 title 与 00/12 注释及 spec 的「不参与折叠」口径统一改「最后候选折叠」（zuBarFoldOrder rank -1 实为降序末位、极端挤压下照折，与实现及测试注释一致）。
     * → v360 turn-text 回推「零入队」可观测 + 桥补装 pending 重启标记（issue #321 后续诊断；代际让位：v358 被 PR #353 sysmon 主进程段注释占用、v359 已被 PR #349 排序卡布局重做占用且合入时间线在前，顺延 v360）：报告者 v1.5.19 实证 det.rt 全 0（sent=0）而占位行每轮常驻——v343 的桶全在「入队之后」，收集/flush 门控的静默拒绝不留痕。①richTextDiag 增 noKey/noSid/notCur/noInst 四桶（02 分片 zuRequestTurnText/zuFlushRichTextWants 门控处计数，按轮键 pid|tid 借 richTextBlocked 只计一次防逐拍翻倍，入队即解封、zuResetRichText 换代清空），noKey=富文本身份拒绝（静态桥补装 pending——Windows asar 被运行中客户端占用转待替换链——期间 scope 属性缺席、无桥回退再被远端证据 fail-closed 拒（#40 契约）时的典型落点）；det.rt（03 分片）同步落盘。②bridgeInfo 增 scopeAttrs（12 分片）：沿 wantedEl 上溯会话根查 data-zusage-scope-version=1（与 readPaneScope 同一门），0=静态桥缺席——与 noKey 对读即知「占位常驻且零入队」是否桥 pending 所致。③安装链（plugins/zcode-token-usage-statusbar/overlay_install.py）：ensure_renderer_bridge 的 replace-failed→pending 路径 publish 落定后按主安装同语义 record_restart({state:"pending-install",installation:{asar,entryHash=sha256(entry_bytes_of(stage))}}) 写 .plugin-restart-required——v172 取消会话文字提醒后红点是 pending 唯一用户可见信号，缺它则「桥 pending→scope 属性缺席→富文本 fail-closed」整条链零可诊断（报告者「升级后重启仍未见红点」即此缺口）；swap 时经 publish_install 记 publishedAt、下次启动 loader ack 销账，生命周期与主安装一致（tests/test_bridge_pending.py 全链锁定）。
     * → v361 重置卡刷新提速+事件触发（借宿主 Coding Plan 提醒链模式）：①主进程 quota-client——RESET_TTL_MS 5min→2min（status 只读查询），bigmodel 个人链列表增强子链独立 RESET_LIST_TTL_MS=10min（尝试即计时，force 仍必打，团队分支 list 即主链不受限），新增 pokeReset()（仅 ok 态、fetchedAt 旧于 RESET_POKE_GAP_MS=30s 的族置 nextAt=0 借 tickReset 守卫拉新，失败退避/auth 冻结/idle 族不唤醒——事件不越过退避与冻结，返回唤醒族数，门控关=0）。②主桥——pluginRequest 新 action quota-poke（冷文件，respond {ok,poked}；门控全在 pokeReset 内，不设 quotaEnabled 条件）。③渲染端——document visibilitychange 变 visible 且 state.resetBadge 时发 quota-poke（11 分片末尾 listenGlobal 随实例 dispose 摘除）；悬停重置卡徽标 showRstTip 入口同发（查看即拉新，对应宿主「订阅者挂载即投影」）；tooltip 图例文案同步新节奏。chip 点击 quota-refresh 强制语义不变；旧渲染端不发 poke、旧主进程回 unknown 均无害。
     * → v362 系统状态设置页与 Tooltip 深度优化（statusbar-system-status.md（git 历史） UI 批；原拟 v357 与 PR #352 Windows 兼容批同号顺延 v359 后，PR #349 排序卡重做线又占 v359、v360/v361 相继被 turn-text 与重置卡批次占用，再顺延 v362）：①设置卡 Grid 重构——监控指标/显示方式/采样频率/磁盘监控范围分组小节标题（.zu-syscfg-cap），阈值改三列表（.zu-syscfg-ths：指标|预警|危险，%固定后缀 .zu-syscfg-unit），数字输入框显式边框/背景/28px 高（v356 基线 computed 实证 border:0px+透明背景），checkbox 显式 order:0 抵消 .zu-settings input[type=checkbox]{order:2}（v356 基线实证开关被排到文字后面），显示格式 option 短文案（详细说明移帮助行）；真实预览 sysmonPreviewHtml 共享函数（06 buildPanel 与 07 sysmonApplyFace 同一产出）：跟随显示格式（auto 以 full 演示）、全关显空状态、无帧加「采集中」尾注；阈值关系校验（00 分片 sysThresholdIssues：CPU/内存 warn<crit、磁盘 warn>crit）——非法候选不写入不悄悄交换，回填原生效值+行内红字（.zu-syscfg-therr）+输入框红边（.zu-syscfg-bad），合法写入回填 clamp 后实际生效值（HTML min/max 不拦键入）。②Tooltip 紧凑重构——三区改「标签列|主数值|右侧辅助」Grid（.zu-sys-grid），CPU 主数值直读百分比（去「整机使用率」前缀）、Load 恒两位小数，磁盘区去重复挂载点行（主卷角色并入区头右侧「当前：系统卷」），APFS 共享容器卷不重复容量（后端 sysmon-client 仅 / 与 /System/Volumes/Data 同 diskN 前缀时标 container 字段；前端同容器首行带徽记、后续行显「共享容器空间」，两行相同数值曾误导「磁盘翻倍」），当前监控卷高亮改轻背景+左 2px 强调线（.zu-sys-vrowon 替代 .zu-sys-cur 大灰底），阈值图例精简为三色点一行+ⓘ 按钮（data-zu-sys-th 点击切换内联展开区 data-zu-sys-thexp，明细动态读 cfg 且关系非法标红；只挂 click 不进 pointerdown——toggle 非同值幂等会翻回去；tip.__zuSysExp 跨重建保留、hideTip 清零），刷新说明换时钟图标（纯说明非按钮），warnColors 关时点转中性灰+注明「颜色提示已关闭」，Swap 有效 0 值显示（number 判定替代 >0）。③接线——drawTip 重建后恢复 sysmon 展开态、全量 tip click/mousedown 委托加 [data-zu-sys-th] 分支、01 sysTip 同款三链、09 syncPanel 同步阈值提示；chip blur 加 relatedTarget 守卫（焦点入浮层不收卡，ⓘ click 可达）。
     * → v363 增强历史默认开启落盘（用户 2026-11-16 拍板；prompt-enhance.md（git 历史） 持久化契约同步）：「在本机保存增强历史」缺省视为开启——配置无 saveHistory 键即读盘+落盘 enhance-history.json，仅显式保存过 false 才回退仅内存保留（关闭态重启即清空契约不变）。四处缺省判定同批翻转：enhanceProviderView 归一化由「=== true」改「!== false」、loadEnhanceHistoryDisk 读盘门由「!== true」改「=== false」、persistEnhanceHistory 落盘门由「!saveHistory」改「=== false」、enhance-history-list 回执 saveHistory 字段由「=== true」改「!== false」，渲染端 EP 分区复选框初始化同步（09 分片）；「自动降级模型」开关本就缺省开启（!== false）不变。Windows 平台门恒拒落盘的既有限制不变。review 修复批：读回同走 30 天/100 条裁剪并在裁剪发生时回写磁盘；本分片勾选说明补「默认开启」与「关闭后已落盘文件保留、重新开启后可在历史面板清空」披露；新增 inject-enhance-history 回归测试 6 例。版本号顺延说明：v360/v361/v362 已被并行批次占用，直接取下一空号。
     * → v364 系统状态 Tooltip 三处修订（用户实测反馈；statusbar-system-status.md（git 历史） 同步）：①去 .zu-sys-tip 内层 padding（原 11px 14px 12px）——宿主通用 .tip 容器自带 10px 13px，双叠加曾致内容离框过远；②当前监控卷高亮去左 2px 强调线（.zu-sys-vrowon 仅保留品牌色 8% 轻背景，用户主题下 inset 线显白被当瑕疵）；③Load 1m/5m/15m 与 Wired / Swap 数值加悬停解释：.zu-sys-hint 点状下划线 + 纯 CSS :hover 向下弹 .zu-sys-hintpop 小气泡（300px 宽、双语 L() 文案）——零事件链，不碰全量 tip click/mousedown 委托与 pointerdown 断言；宿主 .tip 容器 overflow:auto，absolute 气泡向下弹留在内容区内不触发滚动区域；帧重建后 :hover 实时重算气泡不丢。
     * → v365 系统状态磁盘表三处间距修订（用户实测反馈，接 v364）：①表行 .zu-sys-vr padding 右 6px 归 0（改 3px 0 3px 6px）——数值列右缘贴内容区右缘，与「14 核」「64%」「当前：系统卷」等右侧辅助列对齐；左 6px 保留供卷名缩进与高亮背景不贴左。②表头 .zu-sys-vh 加 margin-bottom:4px——高亮数据行背景曾紧贴表头分割线（无间距），表头与数据行拉开 4px。③.zu-sys-vols 去 scrollbar-gutter:stable——常显滚动条系统（macOS「总是显示」）该属性恒留 15px 槽，是行右侧空隙大头；去掉后 >6 卷滚动时滚动条占位列宽微跳（罕见场景可接受），≤6 卷（绝大多数）完全贴右。
     * → v366 磁盘表行 padding 左右对称（用户实测反馈，修正 v365①）：.zu-sys-vr 恢复 padding:3px 6px——v365 把右侧归 0 后高亮背景左 6px 右 0px 不对称；用户要求左右一致。v365 的实质（去 scrollbar-gutter:stable 槽与表头间距）保持不变。
     * → v367 系统状态设置卡内容边距统一（用户实测反馈）：.zu-syscfg.zu-layout-card 卡根加 padding:0 12px 12px，作用域内 .zu-layout-head/.zu-layout-note 自带水平 12px 归零（垂直保留）——此前卡根无内边距、仅通用 head/note 有 12px，预览/分组标题/行/阈值表全部贴卡边框，与标题错位。源顺序在通用 .zu-settings .zu-layout-head 之后、同特异性覆盖成立。
     * → v368 水平对齐说明左边距修复（用户实测反馈）：.zu-just-block 里的对齐 pnote 曾贴左缘——「仅默认样式生效…」包在 .zu-just-block 容器内，吃不到 .zu-settings-card>.pnote（直接子选择器）的 12px；补 .zu-settings .zu-just-block .pnote{padding:2px 12px 4px} 与卡直接子 pnote、.zu-theme-options 的 12px 对齐。同卡「精简」说明是直接子元素本就有 padding，不受影响。
     * → v369 系统状态 Tooltip 按《深色系统状态概览面板》设计稿图标化（statusbar-system-status.md（git 历史） 同步）：①三区指标行统一图标区 .zu-sys-lead（grid-row:1/3 跨主数值/sub 两行 align-self:center）= .zu-sys-mico 28px 圆角 7px 中性轻背景（foreground 6% color-mix，非品牌非状态色）容器 + 15px 线性 SVG（SYSMON_ICONS 新增 cpu/mem/db 三个 lucide 同款 path + sysMicoSvg 统一属性模板）+ .zu-sys-k 标签升 13px——经 .zu-sys-tip .zu-sys-k 作用域覆写实现（.zu-sys-k 同时是条面格 seg() 标签共享类，基础规则保持 -2px 并加 white-space:nowrap 不动条面；review M1）+ 阈值表数值列宽 52px→56px（review N2 补记）；图标是采集范围标识不随预警变色。②主数值列/sub 行左缘加 1px 竖分隔线（border-left+padding-left:12px，grid 改 auto minmax(0,1fr) auto、row-gap 归 0 由 sub padding-top:3px 承接间距，分隔线连续）；.zu-sys-dhead 对齐 baseline→center（inline-flex lead 的基线落在图标底缘，baseline 对齐曾把「当前：」顶高）。③磁盘表套低对比外框（.zu-sys-vols 1px 边框+8px 圆角+3px 内衬，表头底线框内、高亮行内嵌）。④阈值展开表按行分容器：.zu-sys-tht-h 表头行带底线 / .zu-sys-tht-r 数据行（role=row/rowheader/cell 语义补全），右对齐选择器改 .zu-sys-tht-r>span:not(:first-child) 行内作用域——旧扁平 grid 的 :not(:first-child) 把数据行指标名也右对齐（对齐 bug）。⑤磁盘 other 角色卷名不拼「卷」前缀（「卷 Data」→「Data」，设计稿裸名；project/system 角色前缀保留）；「当前：」中文冒号后空格移除（空格只留英文串 current:）。⑥顺手修复 v367 遗留的 v359 级联锁违例（overlay-statusbar-layout bareLayoutRules 抓到 .zu-syscfg.zu-layout-card/.zu-layout-head/.zu-layout-note 三条裸规则头）——补 .zu-settings 前缀，特异性 (0,3,0) 高于通用 head/note，覆盖不再依赖源顺序，计算样式不变；该失败在 v367 会话即存在（未跑全套件），非本批引入。
     * → v370 会话累计卡标题行超长会话名布局修复（用户实测截图：大字标题被挤成「会话累/计」两行、名称溢出紧凑卡；stat-tooltip-large-text.md（git 历史） 同步）：根因=.zu-tt-name 容器作为 .zu-stat-head 的 flex 子项 min-width:auto 解析为 min-content（标题文字+8px+名称 min-content），450px 紧凑卡内标题列被压到 min-content 以下，「会话累计」四字逐字折行、名称 360px 帽仍超剩余宽。修复四处（均 06 基础规则，项目卡 .zu-pj-title 同名容器一并受益）：.zu-stat-title 加 white-space:nowrap+min-width:0（标题文字恒单行——nowrap 继承给匿名 flex item 保其不缩；标题列保持缺省 flex:0 1 auto 可收缩，收缩额度全让给名称。初版曾加 flex:0 0 auto 锁死标题列，实机量测发现名称 360px 帽仍把范围胶囊顶出卡外，改回可收缩）、.zu-stat-scope 加 flex:0 0 auto（范围胶囊不压缩）、.zu-tt-name 加 min-width:0（解除 auto 最小尺寸）、.zu-st-name 加 flex:0 1 auto+min-width:0（名称在剩余宽度内收缩进既有 ellipsis，360px 仍为上限）；正常长度名称不触发收缩、排版不变。
     * → v371 其它浮层长动态文本防护批（v370 同根因全面排查，两路审计+逐项核实；stat-tooltip-large-text.md（git 历史） 同步）：①增强历史小浮层 .zu-eh-phase 补 min-width:0+overflow:hidden+ellipsis——相位可含上游错误原文（长 URL/服务端消息），nowrap 无裁切曾撑破头部（与 v370 同型）。②精简摘要 .tip .rt-models .rt-row b 补 max-width:300px——table-cell 上 zu-model-fit 的 ellipsis 与 fitModelNames 缩字号兜底在无宽度帽的 auto 布局 cell 上双双失效，超长模型名曾把摘要卡撑出横滚；口径同项目表首列帽。③子代理任务页 .zu-spsub 由 flex:0 0 auto 改 flex:0 1 auto+min-width:0+max-width:45%+ellipsis，渲染端补 title 全名——长 agent 名曾把任务名 h3 挤到逐字折行。④额度浮层 .qt-h 补 overflow-wrap:anywhere（远端可控套餐/供应商名，同浮层数据行/qt-note 本就有、唯标题漏配）。⑤四处 data-tip 伪元素气泡补 overflow-wrap:anywhere（.zu-mp-tst 探测状态含 URL/错误原文必现溢出；.zu-sl-model 单个超长模型 id；.zu-rot-tipt/.zu-rot-livetip 防护性补齐）。⑥词包弹窗 .zu-rot-pk-title 补 min-width:0+ellipsis+nowrap、JS 补 title 全名（packId 回退长名）。⑦速度 V1 估宽分级 fit2/fit3 作用域扩 .zu-speed-hero——legacy hero（精简 chip 旧快照回退卡）o.main 可含 MCP 长工具动词，此前分级类只挂 .zu-speed-left 永不命中，36px nowrap 大字溢出 KPI 卡；短读数不带 fit 类排版不变。⑧工作流 run chip tooltip 作用域前缀 .zusage-wfrun-tip 改 .zusage-subrate-tip——浮层宿主类名恒为后者（showSubTip 从不挂前者），旧前缀整段 CSS 是死代码，wf-name 单行省略/数值右对齐从未生效（靠继承 anywhere 折行侥幸不破）；wf-* 类仅该构建器产出，改前缀无串扰。已充分防护无需动：Git tooltip（break-all）、sysmon 卷表（minmax(0,1fr)+ellipsis）、项目卡 pname（v303 compact 已齐）、fxTip 模型行（inline-block+帽）、V2 左卡标题/模型/时间胶囊、增强历史全量表格（fixed+ellipsis）。
     * → v372 统计卡/项目卡标题行外层垂直居中（用户实机指认）：.zu-stat-head 与 .zu-pj-head 的 align-items 由 baseline 改 center——baseline 把范围胶囊/Tab 中心拖低 ~2.5px（CDP 量测 cy 490.3 vs 标题 487.8）；只改外层 head 行对齐，六统计卡与项目卡同样生效，无名称的卡（本轮/今日/工具）居中无副作用。标题容器内部（.zu-tt-name）本就 center；项目卡内部 .zu-pj-title 的 baseline!important 遗留由 v373 单独修。
     * → v373 修复收尾两处审查 MINOR（review-fix-merge 第一轮）：①项目卡内部标题+项目名垂直居中——07 分片 statCompactStyle("project") 的 .zu-stat-tip--project .zu-pj-title 由 align-items:baseline!important 改 center!important（v290–v304 遗留，CDP 量测项目名中心比大标题低 ~1.7px，同 v372 根因；ellipsis/收缩链不变）；②工作流 run tooltip 补 .zusage-subrate-tip .sub-agent 灰色小字徽标样式（两个构建器共用 subTip DOM、各注入自己的 style，旧仅 subRowTipHTML 携带，wf 的 runShort 命中不到——既存问题，v371 改作用域后同段收尾）。
     * → v374 会话名省略号补 title 全名（PR 最终自审 F1）：截断项契约对齐项目名/词包标题/agent 名——
       * .zu-st-name 渲染时 title=压缩后的全名（escAttr 属性转义），发版条目「鼠标悬停可看全名」落地。
     * → v375 统计 tooltip 模型明细表新增「平均速度」列：本轮/会话
       * 累计/今日/项目累计/子代理统一浮层五列表（模型/Token用量/请求/平均速度/预估费用，费用关收四列），
       * 精简摘要行式明细同步追加 X.X t/s；值=zusage 快照逐模型 avg_tps（Σ有效输出÷Σ有效窗口，同 KPI），
       * 非 number/≤0 显 —；后端 _turn_rate 顺带按模型累加、会话/今日缓存改携带结构零新增扫描。
     * → v376 回答末尾统计行：生成耗时分级中文（<60s 保持一位
       * 小数、≥60s 「分/秒」、≥1h 「时/分/秒」）；本轮模型 id 去重前置到 token/s(本轮) 之前；
       * 累计后拼本轮预估费用（¥/$，受 state.cost 经 turn-text 请求 --no-cost 门控）；费用开关切换
       * bump richTextUnitEpoch 刷代谢行；⏱ 采样时刻/上轮行格式不变。
     * → v377 手机远控中继统一桌面 overlay（mobile-unified-overlay.md（git 历史）；移动端原 v363/v364 与主线撞号，按合入顺序顺延 v377）：目标数值投影与匿名 binding 隔离；移动接收端内嵌唯一桌面 overlay，本地/WSL/SSH 共用相同状态条、设置和 tooltip。
     * → v378 清理手机中继无消费者分片与冗余移动分支（mobile-relay.md（git 历史）；原 v350/v364 与主线撞号，按合入顺序顺延 v378）：删除 13-mobile-chips（桌面 DOM chips 采集已无消费者，主进程目标发现改读宿主 preload 状态）、移动端不启动 10Hz 桥心跳、去掉 speed_history 与移动缓存清空的空转守卫、删除 06/07 旧手机提取锚点（zm-cell-css/zm-band-css/zm-band-css-light/zm-show-rows/zm-ico；当前构建直接内嵌完整 overlay）；桌面渲染与既有移动快照语义不变。
     * → v379 ⚙ 设置面板底栏新增「重启 ZCode」按钮（用户规格；本地曾占 v377，因主线 v377/v378 已被手机中继批占用按合入顺序顺延）：置于滚动提示左侧，与「插件更新」分区内同名按钮共用 data-update=relaunch 点击状态机（二次确认/正在重启/回执三路还原），两枚按钮 armed/sent/禁用/待重启高亮同步；旧主进程缺 relaunchSupported 时同款降级隐藏。review 加固：5s 确认定时器发送/dispose 两路清理；ok 守卫读当前 DOM sent（非闭包旧节点）+ relaunchSeq 代际丢弃过期回执，防面板重建后迟到 ok 重挂 90s alive 误清新一轮重启。
     * → v380 命中层视觉透明豁免（用户实报：主窗口开模型选择器，右侧辅助对话状态条消失、弹层关闭即恢复）：宿主模型菜单 Radix DropdownMenu modal 开启时另挂「fixed 全屏 + 无底色 + 仅 pointer-events:auto」透明层拦 webview 插件外侧点击，body 同时被设 pointer-events:none 令应用树被命中测试跳过——z 序低于该层的 composer（辅助对话 pane 无主 Composer 的 z-20 抬升）中心命中该层，v65 部分遮挡豁免因整体罩住不成立，迟滞 400ms 后整条收起。hitSelf 在 v65 豁免后补「无底色、无背景图、无 backdrop-filter 的命中层不算视觉遮挡」，与 modalOpen「遮罩必带底色」同哲学；带底色/模糊的真模态遮罩行为不变，coverOK/cardHitOK 无 v65 豁免链路不动（on 判定为 reallyVisible||coverOK 的 OR，第二腿 false 无碍）。
     * → v381 撤销 v87/v116 的「draft 空窗合成思考中」（用户实报：什么都没干的辅助对话永久假「思考中…4分30秒」走字）：宿主 product-projection.ts onTurnStarted 复核——userInput/turnHeader 行与 phase:"running" 在同一 reducer 批次原子生效，draft 且窗口为空 ⇔ 会话从未有过任何输入，不是「已发送待 header」的瞬态；辅助对话（createSelectionSideSession）新建后宿主即建好 store（draft+空窗），pane 一开桥就绑上，v87/v116 合成立即触发并按绑定时长（bornAt）走字。合成条件收窄为仅 phase==="running"；发送动作到 TurnStarted 事件的亚秒级窗口速度格退回 DB 静态数字，可接受。场景⑤断言随语义翻转，①-④/⑥ 守卫保留。
     * → v382 套餐额度 chip 工具栏四级响应式：按 trailing 行真实可用宽度在 L0 完整→L1 紧凑→L2 摘要（主窗口+N）→L3 图标+值→L3I 纯图标→hidden 极限隐藏间选级，展开迟滞 20px/收缩即时/hidden 回展同门控；可用宽度按「锚点间距+当前宽」不变式测量（trailing 行右对齐贴内容，禁用容器宽−内容式相减，曾致 chip 摘除后永久隐藏黑洞）；lead 右缘锚 [data-composer-leading-content] 回退 Git chip，双缺失 fail-safe 保持 L0。窗口标签全档统一短标签（用户拍板终态=今日/5时/7天/月/套餐，tooltip 窗口行保留全称）；测量探针镜像各档盒模型（L1 gap、+N 字号）；档位色/口径/tooltip 数据全沿旧链。收口 review：quotaLeadingRight/HYST 入测试缝、L3/L3I 补 ⚠、缝随实例 dispose 清理、quotaRemainPct 单一实现。
     * → v383 Git 状态 chip 工具栏四级响应式：按前导区真实可用宽度在 L0 完整→L1 紧凑（既有 zu-compact）→L2 摘要（风险短标+工作段+⋯）→L3 最小（图标+状态点+风险短标）→L3I 纯图标（点色承载风险）→hidden 极限摘除间选级，复用额度 chip 泛型选级（展开迟滞 20/收缩即时/hidden 回展同门控）；可用宽度=「leadA 宽 −（leadC 宽 − chipW）」反自指不变式（leadA 为 flex-1 窗口驱动，实机恒等式取证），未标定结构 fail-safe 保留旧两态（gitChipCompactLegacy：宿主 compact 强制 + 32px 迟滞，绝不隐藏——pill 夹具实证伸缩行会把行内求和压成伪 0）；风险（冲突/操作中/过期）各级保留，aria 恒全量，绝不拼接 ins/del 假汇总；候选宽按「等级|候选串|语言|字号」缓存，零宽不缓存。
     * → v384 生成速度 Tooltip V3：模型级真实速度（zusage msl 四元组 [mIdx,out,ms,n] + mkeys 身份表 + 顶层 speed_days 全历史按日×模型桶，550 日上限+truncated 探针，门控同 speed_history）；渲染端新增 04-speed-v3-{core,charts,heat,view,wire}.js 五分片：spd3Unpack/spd3Analyze 20 组合管线（Σ有效输出÷Σ有效生成窗口单一口径，绝不算术平均）、SPD3_PALETTE 纯哈希模型配色（跨视图稳定）、spd3Filter 筛选状态机（auto/sel/显式空态，chips+搜索弹出层，Esc 分层收起）、单/多模型双布局左卡（分布=按请求数，恰 100%）、五视图（最近混合轮中性柱色/今天小时柱与多模型折线/近7天折线+虚线总体/本月·全部热力图+模型色点），920×480 外壳；V2 双 Tab 卡整体退役（spdAnalyze/spdChartHTML/speedCardV2HTML/spdRebuildOr 等删除，V1 卡与旧快照回退逐字保留）；speed_days 粘性（__zusageSpdDaysSticky）与轮表粘性同链。
     * → v385 OpenCode Go 模型口径换算（issue #382；本分支曾占 v382，与主线额度 chip 响应式撞号按合入顺序顺延）：官方按模型给月度额度（opencode.ai/go "allowances vary by model"）而 /console/api/go/status 的 meters 是账户基线池（Go 档 $60/月实测），DeepSeek V4.1 Flash（$100/月）会少显示 40%。渲染端 11 分片新增 quotaOpencodeModelView：源 id 为 opencode（含复合源）+ 模型命中 opencode.ai/go 快照表（2026-11-17，28 款）+ 月窗 total 恰等于 Go 档基线 60（档位锚定；Plus 基线未验证不换算）时，5h/周/月窗口总额=模型月度额度×活接口窗占比（不硬编码 20%/50%）、used 是账户实际花费保留原值、percent 重算钳 [0,100]、remaining 重算，原对象不变异；锚不上（未知模型/表过期/兜底链无金额锚点）一律显示活接口基线绝不伪造；chip 面分段与 chip.__zuQ.q 同吃换算视图，tooltip 页脚换模型口径披露；数据链/协议/重查零改动（「模型不入键」取舍不变）。规格 opencode-model-allowance.md（git 历史）。
     * → v386 生成速度 Tooltip V3 合入主线（内容同上方 v384 条目；v384 号已被本分支占用、v385 已被主线 OpenCode Go 换算占用，按合入顺序顺延 v386）：分片与行为即 v384 批次终态，叠加主线 v385 换算（11 分片两特性并存互不干涉）。
     * → v387 速度 Tooltip 实机 UI/UX 深审修复批（spec §11，根因真机 CDP 实测）：宽度链释放规则 box-sizing:border-box+952/根 min(920px,100vw-60)——border-box 内容区 892<根 920 曾致 Tab 组越出 tip 外缘 14px 被裁；柱图槽位满幅（密度三档 18/14/10px、峰值/最低/最新/悬停恒显+估宽让位）；折线 SVG width=100% 百分比 x 坐标（幻影溢出 636>606 根治）；多模型左卡主数字恒在+计数三语义「已选 X/Y · 本期有效 N」；空态接管（emptyReason 分类+清除筛选/查看全部时间按钮 data-sv3-act）；进行日桶 b 钳 now（hover「截至 HH:mm」不显未来区间）；live 徽标「实时估算中」；同名异供应商副标；标题 SVG 化；month 行高自适应+hist 列宽帽 64px+>26 周按日历月聚合（月卡不伪造每模型分量）；移除较低/较高双色图例。
     * → v395 生成速度 Tooltip V6「全部」Tab 自适应（spec §18）：统一布局选择 spd3SelectHistoryLayout 按未筛选 axis 自然日跨度 spanDays 分四档（≤7 日卡 / 8–21 紧凑日历 / 22–63 完整日历 / >63 贡献热力，activeDays 只做密度披露不裁轴）；两档日历共用 spd3CalHTML 靠 zu3-cal-dense 区隔；空日不再逐格重复「无记录」文字（只留日号+低对比底，aria 保留）；固定高 450 与 v394 分布表恒展开裁定不变。
     * → v396 单模型左卡同构分布块（spec §19，用户裁定）：单模型不再早返回 .zu-sv3-model 单行胶囊，落入多模型同构分布块（本期有效计数 + 分布标题 + dbar + dwrap 明细表），1 模型=1 段 100% + 表头 1 行；「请求轮次」由 count 行承载不再单列，保留「有效输出」kv（fmtTok 在场）；spd3DotAndName/.zu-sv3-model 死代码删除。
     * → v397 分布表滚动条外移与表格增宽（spec §20，用户裁定）：.zu-sv3-dwrap margin-right:-8px 右扩（滚动条右移、表格净宽+8px，距边框仍余4px）+滚动条细化（scrollbar-width:thin/scrollbar-color + webkit 6px 回退，旧 Windows 17px 经典条挤占表格）；内滚 max-height:150px/overflow-y:auto 契约不变。
     * → v398 无滚动条时恒定保留右侧边界间距（spec §21，用户裁定）：.zu-sv3-dwrap 加 scrollbar-gutter:stable——滚动条槽位恒定预留，无滚动条（模型少不滚）时仍留 6px 空白，表格右缘距卡片边框恒 4+6=10px，不随有无滚动条贴边/跳动；数据/固定高/其它布局不变。
     * → v399 柱状图常规柱数值显示（spec §22，用户截图裁定）：spd3BarCols 估宽 fits 留白 +8→+2（字符数×6 已含 tabular 字体余量，旧 +8 双重留白致 18 柱常规位整片让位、只剩峰/低/新 2 读数）；18 柱常规值全显，24 柱/窄窗仍让位避免重叠；n>24 抽样步长 maxLbl+8 与速度口径不变。
     * → v400 筛选条 chips 动态预算（spec §23，用户截图裁定）：spd3FilterBarHTML 常驻预算 v387 硬编码 3 改视口感知——可用宽逐枚估宽（visW：CJK≈11px/ASCII≈6px，chip 名帽 137）装多少显多少、下限仍 3、+N 预留 36 保证入口可见；VM/无 window 回退 3 既有断言不变；恒单行/chips 池序/弹出层/fcount 语义零改动。
     * → v401 千问 Token Plan 额度源（issue #399）：⚙ 额度源面板新增 qianwen 行（登录按钮 .zu-src-signin 走官方设备码授权 + 2s 轮询状态 + 手填 token 字段），凭据披露句补 qianwenai 三域与授权说明；额度链与桥动作在 quota-client.cjs / inject-main.cjs。
     * → v402 左卡计数行并入标题行（spec §24，用户裁定）：.zu-sv3-count（cube+N 模型·M 轮）从主数字下独立行移入 .zu-sv3-title-row（ltitle 后、live 徽标前），文案去「本期有效」前缀（en 去 active）；CSS 去 margin-top、span nowrap；miss 提示仍随 count 块换行；筛选条 fcount「本期有效」不动。
     * → v403 计数行去图标与量词（spec §24.3，用户裁定）：删 cube 图标（SPD3_SVG_CUBE 常量与 .zu-sv3-count svg CSS 一并退役，唯一消费者）、「N 个模型·M 轮」→「N 模型·M 轮」（en 不变）。
     * → v404 计数行前缀分隔符（spec §24.4，用户裁定）：count span 前加「 · 」引导——「 · N 模型·M 轮」（en 同），与标题间视觉分隔。
     * → v405 「增强提示词按钮」开关迁入「提示词增强」分区顶部（表单前）；按 enhanceEnabled 推送同步各窗口勾选态，关闭时禁用新测试；说明区分默认会话模型与已保存的自定义供应商，移除已退役的撤销窗文案。
     * → v406 药丸条面隐藏滚动条（用户反馈）：.zu-pill .zu-main 去 scrollbar-width:thin 覆盖（回落基础 .zu-main 的 scrollbar-width:none），webkit 回退选择器去 :not(.zu-pill) 限定；窄时横向滚动行为不变（zu-clip 渐隐、聚焦滚入照旧），只是不再画出滚动条。
     * → v407 worktree 会话 Git chip 路径修正：快照顶层 worktrees（zusage 桌面链新增 include_worktree）按 sid 给出受管 worktree 真实 cwd，publishGitPaths/gitChipView/点击刷新用其覆写查询与显示路径（宿主分栏 workspacePath 对 worktree 会话是项目主目录，原实现读的是主 checkout 的分支）；tooltip 单仓路径加「受管 Worktree」（bucket·根目录）与「起点」（创建记录 ref/sha 短/当前 HEAD）两行，全部过 gitEsc；非受管/缺帧/远端行为不变。
     * → v408 问询/权限确认面板下默认样式保持 in-card 平铺（issue #408，用户实报）：宿主 elicitation 弹层打开时 chat-composer-region display:none、面板内回答输入框成为 pane 候选，composerCardOf→panelCardOf 锚定 [data-elicitation-dialog-card]，但该卡无 group/toolbar，mountInCard 失败回落 below-card 悬浮胶囊（默认样式下出现药丸外观）。mountInCard 新增 panelRowOf：面板卡（data-elicitation-dialog-card）无工具行时改挂 [data-elicitation-dialog-footer] 之后的内容列末行，沿用 .zu-in 扁平外观；cardHost 记录实际宿主（帧级补挂/同卡去重按它判定）；普通卡片与药丸/精简主题行为不变。
     * → v409 worktree chip 令牌与 tooltip 全量信息（用户规格）：chip/aria/响应式候选在 worktree 游离检出时分支令牌由 HEAD 改显 WorkTree（gitChipAria 第三参 wt，三处同令牌）；tooltip worktree 区块重组为「受管 Worktree」（bucket·名称短标识）、「Worktree 根目录」（仅 monorepo cwd≠root 时单列，不与目录行重复）、「主仓库」（.git 链接文件上溯源仓库，fail-soft）、「起点」、「创建于」（创建记录 time.start）；分支行游离时注 worktree 检出未建分支；快照 worktrees 字段新增 created/sourceRoot（_worktree_origin 返回三元组 + _worktree_source_root）。
     * → v410 worktree 令牌改小写（用户规格）：gitBranchToken 与 aria 的 WorkTree→worktree（游离检出令牌、aria「worktree（游离检出）」），文档同步。
     * → v411 git tooltip 逐文件变更清单（用户规格）：单仓查询 parseGitPorcelain 增可选收文件明细（collectFiles 仅 gitSingleStatus 开启，多仓聚合不收；帽 60 条，ft=changed+untracked 真实总数），每条 {p, s}（s=conflict/untracked/deleted/renamed/added/modified 展示标签）；tooltip worktree 区块后、「更新于」行前插「变更文件」滚动小节（复用 .zu-git-rows 容器 + 新 .zu-gf 标签列，冲突红其余黄，浅色变体；超出帽尾行「另有 N 项未列出」），chip 本体与 aria 不含逐文件；inject-main.cjs 冷文件需完全重启生效。
     * → v412 统计 Tooltip 响应式布局（specs/stat-tooltip-responsive.md；本批原立账 v388，与主线 v388–v411 各批撞号，按合入顺序顺延 v412）：四卡理想宽度逐卡分化（本轮 540/会话 600/今日 600/项目 760，实际宽恒 min(理想宽, calc(100vw-16px))；tools 卡保持 450 不入响应式范围）；布局模式 data-zu-mode（full/compact/narrow/tiny）由 positionTip 按卡根实测宽写入（零新增监听），共享响应式核心 :is 四卡作用域——narrow 行一改「总用量整行+输入输出双列」、模型表速度/费用列收起改首列副行（.zu-md-sub 常驻 HTML）、tiny 表格卡片化（thead 收起、td[data-l] 字段名、行分隔线）、页脚区间整行换行、项目名 narrow 起换行独占第二行；statModelsTable 改直出表格（th/td 列类+data-l，tools 卡 statTable 不动）；statKpi 值节点补 title 完整值兜底；.tbody 滚动条从隐藏改可见细条；@media(max-width:375px) 兜底打开中窗口骤缩的模式陈旧（卡宽=min(理想宽,vw-16)，视口断点与卡宽断点一一对应）。
     * → v413 齿轮悬停更新日志卡（用户规格，样式对标宿主 UpdateReleaseNotesTooltip）：待重启红点亮起（updDotOn，v208 语义不变——发现新版未安装仍不亮、不触发）时悬停/聚焦 ⚙ 弹 384px 文档级浮卡（.zusage-upd-note-tip，01 分片单例+220ms 移入保活+三档钳位、右缘对齐齿轮），展示 markerVersion（退 pendingRelease）的 Release 日志：标题+日期+「已安装待重启」说明+notesHtml 全量正文（64KB 钳制/升级注意节高亮），mirror 与 verified:false 如实注记；syncUpdate 红点亮起即后台预取（updNotePrefetch，主进程 1h 缓存兜底），悬停未就绪显加载态回包原地填充，失败/回执丢失 120s 转可读错误（复用设置页超时常量，unknown action 显旧主进程文案）+指引不加重试；数据独立于设置页 notesResult（面板粘性选择互不干扰），悬停不 ack 红点（已读仍以点进「插件更新」分区为准），齿轮点击开面板即收卡互斥，show 路径取消在途收起防重入闪烁。
     * → v414 更新日志卡预取时序防御（3.19.1 实机 coordErr）：syncUpdate 至 updNotePrefetch 首拍早于 updNoteState 模块级赋值（issue #55 同款「var 只提升声明，读到 undefined 拖垮实例创建」），红点亮起才走得到该分支——spawn 半途夭折、主条整条不挂（.zusage-root 缺席、insts 退化 auto= 兜底）。修复：updNoteEnsure 懒初始化兜底 + 预取调用点 try 包裹记 __zusageDiag.updNoteErr（与 acPanelErr/quotaSrcErr/notesErr 同款），预取异常不参与实例存亡；红点不亮路径零行为变化。
     * → v415 速度 Tooltip V3 左卡 live 徽标移除（用户裁定）：标题行不再展示「实时估算中」及思考/工具等 statusText 临时态（.zu-sv3-sub 徽标结构与样式删除），速度含义恒为统计口径；wire memo 键随之去 live.statusText（实时态走字不再触发整卡重拼），spd3RebuildOr 第 5 参与 spd3LeftHTML 第 2 参保留签名兼容不消费；状态条 pill 本身的思考/生成状态词不变。
     * → v416 审查收口批（近两日改动 10 路复盘复审）：week 单模型柱状槽位卡 slotDay 修正为 true（v392 自 today 单模型移植时误带 false，日桶悬停卡区间恢复「全天/截至」口径、大字标签恢复综合日均）；统计卡响应式 full 档容差 24px 提到 32px（卡根外层 .tip 自带 28px padding+border，原容差使 full 档在真实 DOM 恒不可达）；v414 补充防御——updNoteState 模块级赋值改保留 buildPanel 期懒初始化对象，首拍预取结果不再被覆盖弃收后重发；台账 v414 行裸箭头改文字衔接（pre-publish 台账解析按「箭头+空格」切段，裸箭头会被切成无版本段打断发布门）。
     * → v417 增强失败诚实分类（issue #429，外部实测报告）：纯 Start Plan 账号增强恒报「HTTP 429」实为上游 1113「余额不足或无可用资源包」——model-puller planKeyOf 取宿主 v2 coding-plan 条目明文 key 不查条目 enabled，条目 disabled 且 key 无资源包时发必败请求。修复：①enhanceText 对 bigmodel start-plan（PLAN_SOURCES 新增 enhanceRequiresV2Key）在无可用 v2 条目 key（缺失、disabled、enc: 密文、空）时零网络 fail-fast 回 kind "plan_auth"（spec「未实现前诚实报 auth」落地；OAuth 兜底直连 messages 被网关 500 拒，v344 实测），resolveEnhanceHost 同门不提供必败 host；②上游错误体含 1113 或「余额不足/无可用资源包」文案归 kind "balance"（error 置空、detail 保留脱敏正文），不再与真实并发限流共用「HTTP 429」文案诱导重试；③渲染端 kindMap 补 balance、plan_auth 文案且 reason 解析改 kind 优先（i18n 层，error 兜底承载短语；旧渲染端读新 kind 落 error 原文，热重载后本地化），设置页 EP 测试内部映射补 plan_auth 短语；zai 两条 start-plan 端点未实测维持诚实尝试不加门。
     * → v418 增强历史「设置」入口修复（CDP 活体实报，并行线收编重排）：悬停面板 footer 与全量面板 header 的设置按钮自 v350 起在真实页面静默失效——openEnhanceSettings 在 01 分片文档级壳层直接引用 spawnInstance 闭包私有的 panel、gear、activateSettingsSec，ReferenceError 被事件分发吞掉，而 VM 切片 ctx 桩注入了同名绑定致用例全绿。修复：实例侧新增 openEnhSettings（增强按钮右键菜单同路径收编复用），经入口按钮 __zuOpenEnhSettings 钩子分发（chip.__zuOpenSub 先例，复用旧节点每拍刷新钩子并以 inactive() 自卫）；壳层先取入口再收 tip，全量面板打开时记录入口供面板内按钮兜底。
     * → v419 更新日志 Markdown 渲染升级（GFM 子集，对齐宿主 streamdown 形态；宿主解析器为打包内部模块不可复用，行为对齐自实现）：09 分片 notesInline 加删除线（~~双波浪）与加粗内嵌斜体（**内允许单 *）；notesBlocks 加嵌套列表（相对首项缩进每 2 空格一级、缩进上限天然钳 3 层、跳级就地上移不丢条目）、任务清单（[ ]/[x] 渲染禁用 checkbox 不再显字面）、GFM 管道表格（表头+分隔行才成表、\| 转义、对齐 :--/:--:/--:、单元格补齐截断到表头列数、行钳 200、收到空行或无管道行）；两作用域（.zu-settings .zu-notes-body 与 .zusage-upd-note-tip .zu-un-body）补 del/嵌套列表/checkbox/表格样式；安全基线不变（HTML 转义、图片禁用、https 链接双验、64KB 钳制、ReDoS 防线），_下划线强调有意不支持。
     * → v420 自动压缩阈值 Token 数模式入 ⚙（引擎 thresholdTokens 协议 v179 起既有，此前仅手改 autocompact.json 生效）：09 分片新增 parseAcValue 双域解析（模式并入数值：30-99 裸数字=percent、≥100000 且 k/K/M 后缀如 300k=tokens、100-999 与非法后缀=null、留空=default）+ formatAcValue 回显规整（整除千位显示 k），syncAutoCompactInputs tokens 模式回显（修复手写配置被面板空值保存抹成 default 的不一致）、sendAutoCompactConfig 按解析模式提交；06 分片数值行文案双模式化；engine-patch.cjs tokens 地板 1000→100000（hook 钳制+writeConfig 拒绝同限）并滚动 legacy——PROLOGUE_V1 推导补 tokens 段替换对（历史值 1000 保真）、新增 PROLOGUE_V2（v194 装机面 percent 新段+tokens 1000）入 ensure 原位换装与 restore 识别，已装机补丁下轮 ensure 静默换装（引擎子进程下个 spawn 起用）。
     * → v421 Git chip 与宿主原生胶囊对齐（刷新时机 + 点击弹层）：①inject-main 弃 10s 轮询改为 fs.watch + 60s 尾随防抖（宿主 useGitAutoRefresh 同值同型：工作区非 Linux 递归 + rev-parse --absolute-git-dir/--git-common-dir 解析的 .git 元数据目录恒递归；事件重置计时器、静默满 60s 全路径一轮；watcher 随路径并集增删，创建失败仅记日志不回退轮询），渲染端 publishGitPaths 只在路径集变化时立即首查、取消快照驱动的 5s 节流重查（askGitRefresh 签名与点击回退链保留）；②chip 点击优先在 pane 节点内查可见的宿主原生胶囊（[data-status-capsule="git"]），命中即派发 pointerdown→mousedown→pointerup→mouseup→click 合成序列唤起原生 Radix 弹层（不刷新不 busy），未命中（干净仓库宿主隐藏胶囊/旧宿主无结构/胶囊不可见）回退原立即刷新链；tooltip 尾注与多仓「更新于」口径文案同步改写。inject-main 为冷文件需完全重启。
     * → v422 Git chip 弹层定位迁移（v421 CDP 真机验收后用户要求）：chip 唤起的原生胶囊弹层默认锚在胶囊上（Radix popper wrapper 内联 transform 定位，强改会被其定位引擎覆盖回），开层后对 wrapper 设独立 translate 属性——与 transform 叠乘、Radix 不写该属性、无覆盖拉锯——把弹层迁到 chip 正上方（水平居中于 chip、底缘距 chip 顶 8px、视口四缘钳 8px）；0–800ms 五档重试等 Radix 异步挂载、令牌去重防连点竞争；胶囊自身点击（非 chip 路径）不迁移保持原生定位；已知外观差异=视觉箭头仍指向胶囊位置。
     * → v423 gitTip 纳入 devKeepTip 契约（用户要求，与增强历史/更新日志 tooltip 同款「不自动收，仅 Escape 手动关」）：hideGitTipSoon（mouseleave 200ms 宽限入口）、chip blur、外点清扫 tipOutsideDown 的 gitTip 分支三处自动收路径加 state.devKeepTip 门；Escape（chip 级窗口捕获 + 全局 tipGlobalEsc）、点击 chip 唤起原生弹层的显式收起、实例销毁/还原生命周期清理不受门；悬停中数据刷新链照旧（enhanceGitChip 内 gitTipFor 命中即 showGitTip 跟随）。
     * → v424 gitTip devKeepTip 漏网补门（v423 真机复测用户报告「鼠标移动后仍关闭」）：v423 只堵了 chip 侧三处，本批补齐剩余自动收路径——①弹层本体 mouseleave（移出 tooltip 即收，正是用户命中路径）；②enhanceGitChip 的 chip 断连重建分支（React 重渲染工具行时旧 chip 离场即收，常驻下弹层滞留待重悬停刷新）；③响应式 hidden 摘除分支。restoreGitChip/cleanupGitTip 生命周期链保持无条件收（作用域失效/开关关闭/热更清理必须收）；Escape 契约不变。
     * → v425 逐文件行对齐宿主弹层形态（用户规格：宿主每行带类型图标与 ±N 行数）：①inject-main 单仓管线 diff HEAD 从 --shortstat 换 --numstat（总量求和口径等价、零新增子进程），parseNumstat 产出每文件 {ins,del} 映射（rename 按 numstat「old => new」/porcelain「old -> new」后段对齐；二进制 -\t- 计 0；无提交仓库回退两段 numstat 逐路径合并），parseGitPorcelain 第三参命中即给文件条目附 add/del（未跟踪天然无数值）；numstat 与 status 都带 core.quotepath=false（中文路径才对得上）；②渲染端「变更文件」行改三段式：列首状态文字（改/新/删…）让位按扩展名的文件类型图标（自带单色 SVG 文件页+扩展名小字，不用宿主 material-icons 资产防注入环境裂图；冲突整标转红、title 保留状态词），行尾追加 ±N（颜色镜像 chip ins/del 双主题）；多仓聚合不收明细不受影响。
     * → v426 压缩阈值模式下拉（用户规格：双域隐式约定改显式选择器）：数值行左侧加 .zu-ac-mode 下拉（百分比（%）/Token 数 两项，order:2 在 .zu-ac-value 改 order:3 之前）；09 分片 parseAcValue 加 mode 参数（percent→30-99、tokens→≥100k 且保留 k/M 后缀，值域判定由下拉驱动不再两域猜测）、syncAutoCompactInputs 按 acModeOf 反推回显 select+输入框、sendAutoCompactConfig 读 select 模式提交、状态行校验与提示文案分模式；select change 只重校验不提交（切模式时旧值非法即提示，input change 才写 autocompact.json）。
     * → v427 压缩分隔线标注改换行版式（用户规格：行尾平拼丑）：11 分片 compSuffixHtml 由单行「· 」串改三行 <br> 版式（日期／变化与减少／缓存四项，缺样本整行省略）；宿主中央 pill 是 inline-flex 行向（icon+label 一行），平拼第三个 flex 项被 min-w-0 收缩把 label 和数字任意折断——只给 pill 补内联 flex-wrap:wrap（React 无 style 属性不回收），标注 span flex:0 0 100% 独占一行换到 label 下方居中、整块 nowrap 防窄窗折断句中；摘除时还原 pill flex-wrap。（补记：压缩标注基础批——zusage `_session_compactions` compactions 快照链、⚙ `zusage3.cmpAnn` 开关与 `syncCompactionRows` 对账数据点——与版式批同树上库，此前无独立条目）
     * → v428 文件类型图标重制（v425 线条文件页+5.2px 小字在真实 14px 行高下糊成一片，用户实拍反馈「看不清」）：参照宿主 JS 徽标形态改实心圆角方块+粗体扩展名大写小字——实底填充保证小尺寸可读，文字色按填充亮度（Rec.601 加权，阈值 162）自动取深(#24292f)/白，冲突专用深红底 #d9534f 白字压过类型色；扩展名截 3 字符（2 字符 7px/3 字符 5.6px），无扩展名纯灰块；仍不引用宿主 material-icons 资产。
     * → v430 压缩阈值模式下拉与输入框垂直居中（用户截图实报；v429 的 .zu-ac-mode align-self:center 已部署即被 harness 实测推翻——label 行高由长说明文字撑起，center 对齐的是整行中心而非输入框，select 跑进说明区）：控件包内层行 .zu-ac-pair{order:2;display:flex;align-items:center;gap:6px}，.zu-ac-mode/.zu-ac-value 去外层 order 与 align-self 改由 pair 承担，两控件固有高度差异在 pair 内相互居中，不依赖硬编码行高（大字号适配安全）。
     * → v431 压缩标注扩列 ①②③④⑥（用户点名）：zusage._session_compactions 增 out/dur/alt（compact 行 output_tokens=摘要长度、completed−started=耗时、执行模型≠压缩后首请求模型才带 alt）；11 分片 compSuffixHtml 改四行——L1 日期+第 N 次+距上次（序数=数组序，间隔走宿主同款两段时长格式，05 分片 formatWorkDuration 同算法本地化 cmpDur）、L2 水位%前缀（用户规格 69%(187,409)→37%(100,122)，窗口复用 ctxOv>nativeCtxVal>快照 context_window 优先级、未知退纯数字）、L4 摘要/耗时/由 X 执行逐项省略。
     * → v432 阈值模式下拉样式对齐项目先例（用户规格「参考项目中的」；v431 被并行压缩标注扩列批占用顺延）：复刻增强历史筛选 .zu-eh-filter 配方——主题令牌边框 var(--color-border)/底 var(--color-input)/圆角 6px/自绘 chevron 箭头（同款 data-URI SVG right 10px center）/appearance:none 去原生外观/字号 calc(ui-font-size - 1px)/focus 边框 brand 色；padding 4px 26px 4px 10px 高度与同行输入框协调（箭头区右 26px）。
     * → v434 压缩标注 L4 措辞（用户规格「摘要」→「压缩消耗」；v433 被并行 11 分片 esc 转义批注占用顺延）：out 是压缩请求自身的消耗产出，旧词易误读为摘要正文长度；en 同步 Summary→Compaction cost，耗时/执行模型不动。
     * → v435 收口审查修复批（四路并行 review 后集中修复；渲染端随本批 overlay 热重载，inject-main 为冷文件需完全重启）：①inject-main git 链 status/numstat 双双 -z 化——非 -z 的 porcelain 引号路径与 numstat rename 箭头/花括号串会让含空格文件名整类丢每文件 ±N 且可撞键污染映射（实证修复，解析改 NUL 分段：porcelain rename=新名段+旧名段、numstat rename=空路径段信号+旧名+新名）；②防抖 tick 撞在途 tick 由静默丢弃改置 gitRefreshPending 补跑（轮询已删，丢弃成本是下次事件+60s）；③watcher 运行期错误把路径摘出登记表待下轮 tick 重建（原死 watcher 永久占位冻结该路径自动刷新）；④在途解析引入 gitWantPaths 校验防孤儿 watcher；⑤before-quit 补 gitWatchTimer/gitWatchers 归属清理；⑥11 分片 compSuffixHtml 的 r.alt（DB model_id）过 esc 转义；⑦onGitClick 头部重复 preventDefault/stopPropagation 去重；⑧zusage after 子查询 completed_at 缺失随 done_at 用 started_at 兜底（防窗口塌陷取错压缩后首条）；⑨测试：inject-git-status/-multi fixtures 全面转 -z、补跨 pane capsule 守卫用例、compactions 非 main_turn 竞争用例与 test_session_compactions 包路径导入、compaction-rows 补 alt 恶意样本断言；⑩文档：rules §6 命令清单、user-guide 图标±N/压缩标注/常驻说明、README 三语 Token 阈值、spec 无自愈与 stale-offset 边界句。
     * → v436 压缩阈值行两处易用性（用户规格）：①数值控件组贴行右缘——.zu-ac-pair 是 span 被 label>span{flex:1} 拉伸占满整行使控件停在中部，改 flex:0 0 auto+margin-left:auto 缩为内容宽并推到行末（输入框居最右）；②模式下拉切换数值自动换算（percent↔tokens 双向）——acConvertOnModeSwitch 按当前会话上下文窗口（lastBand.cw，acWarningText 同源，取不到按 1,000,000 兜底）换算：percent×cw→tokens（65%→650k）、tokens÷cw→percent（300k→30%），仅本侧合法值才换算（空/非法保持原样交状态行提示），结果钳对侧合法域（tokens≥100k、percent 30-99），只改显示不提交（input change 落盘，v426 语义不变）；说明行补换算依据句；09 分片换算调用 try 包裹记 acPanelErr（同 ：210 先例）。**换算时序契约（真机实报回归）：委托分支必须先 syncAutoCompactInputs 再 acConvertOnModeSwitch——sync 会把输入框回写为已保存配置的回显，先换算会被抹回原值（65→切 Token 数仍显 65）；集成序列回归锁在 tests/overlay-autocompact.test.cjs v436 用例尾段**。
     * → v437 压缩标注缓存行去除（爸爸点名）：L3「未缓存输入/缓存读取/缓存创建/缓存命中率」整行不渲染，四行版式回三行（v428 形态减一行）；zusage 侧 cr/cw 字段保留（未来费用/首答估算仍需未缓存口径），仅前端不渲染。
     * → v438 Token 数低于下限失焦自动钳 100k（用户规格）：sendAutoCompactConfig 非法分支分叉——tokens 模式输入纯数字/kM 后缀（如 65、65k、0.05m）低于 100k 时回显规整 100k 并按 thresholdTokens=100000 提交（替代红字提示），非数字（abc 等）与 percent 模式非法仍提示不提交；钳制值与主进程 writeConfig/引擎 hook 下限同源。收口审查批：用例桩去同步回执（回执回调 syncAutoCompactInputs 回写真值会掩盖钳制即时回显，回显断言原未锁到新行为）、状态行 tokens 提示与 README 三语/user-guide 补钳制说明。
     * → v439 增强链 OAuth-only 死路修复（issue #440，外部详报；路径1 网关 500 与路径5 kindMap 缺 server/auth/timeout 已随 v1.5.22 的 GLr 批落地，本批收余下三路）：①model-puller 规则路径同型放行宿主「Coding Plan API-Key」登录的 access.type=zhipu-coding-plan-api-key（宿主 schema 与 api-key 同枚举、合并同分支处理；zhipu-account 运行时换发型仍拒）；②规则查不到或已禁用时按 v2/config.json provider.<id> 自定义供应商条目兜底（宿主设置页供应商只落该文件不进 provider_config 规则；kind→api.type 镜像宿主 j8c 映射：anthropic→anthropic-messages、openai→openai-responses、openai-compatible/未知/缺省→openai-chat-completions；fail-closed：enabled:false/enc: 密文/缺 baseURL/builtin: 与 account: 命名空间不可用；同 id 规则可用时规则优先、禁用则条目兜底，enhanceText/resolveEnhanceHost/listEnhanceHosts 三口同门）；③增强按钮点击入口 custom 模式 win32 平台锁文案如实化（原「请完全重启 ZCode」方向误导——v357 平台门不因重启解除，按 platformLimited 提示「当前平台暂不支持自定义增强供应商」，与设置页 EP 分区同口径）。
     * → v440 悬停门槛（issue #445，用户评论拍板；本提交整批收敛为单一代际）：条面统计格与子代理 preview、工具行 Git/速率（精简 .zu-tsb）/重置卡/套餐额度/增强记录/系统状态六枚 chip、流内子代理速率·工作流卡·状态面板行委托（subTipDocOver）统一悬停门槛——停留 zusage3.tipHoverMs（默认 500ms；⚙ 通用「悬停显示延迟」下拉 100/500/1000/1500/2000，0=恢复划过即显仅手改 LS）才弹出，快速划过不再误触发。条面链（08 分片 tipHoverSchedule/Fire/Cancel）：mousemove 命中换格排程，到点按 lastPt 坐标 elementFromPoint 重命中复核（150ms 节流间隙防「已扫过仍弹」，fail-closed），漂移改靶重排；取消路径含 panel/left-bar、真边界跃迁（tipLeaveAt 的 v99 伪边界 :hover 过滤前置后撤销——排程在途时 tipFor 尚 null，伪 leave 不撤否则流式重排永久打断 dwell、tipBoundaryHide blur/edge 撤先于 1.2s 硬保活窗）、focusin（键盘优先）、改档（含 chip 单槽）、dispose。chip 链（01 分片模块级单槽 zuChipHoverArm/Disarm）：key=chip 元素本体，同 chip 续期不重置等待、换 chip 自动作废、槽身份自校验防过期回调、isConnected 守卫防销毁后重挂；focus/blur 键盘路径保持即时；fxTip/档位说明（tooltip 内 ？ 小目标）与齿轮更新日志卡（红点门控）有意不进门；回答末尾统计行无悬停浮层。收口审查（两轮 6 路并行 review + 私有克隆变异）：修复「待开门窗口内真离开文档不撤排程→指针离窗照弹且无路径收起」MAJOR（tipLeaveAt 重排+tipBoundaryHide/focusin 补撤）与 fire px<0、流内委托撤排程两个变异存活缺口（补行为级断言），全源 harness 种子 tipHoverMs=0 直通既有 chip 测试零感知；与 v247 已移除的 1000ms 停留链无代码关联（tipHover 加星号与 zuChipHover 加星号两族符号不同，v247 符号反锁仍生效）。
     * → v443 轮播实时速度段（用户规格）：loading 行可追加「X t/s」实时速度（⚙ appendLiveSpeed 默认开）——逐窗格绑定（行祖先 [data-session-id] expando 缓存），子代理行取 subRate 槽位实时估算（3s 新鲜度，12 分片新增 subRateSlots() 只读引用导出），主会话行取字符流估算；无会话均值回退（静态 avg 曾让全部行恒显同值，用户实报「一直是 76」已撤），测不到实时速率整段缺席；档位色与速度格同源（tpsBand 内层挂类，全局规则零新增 CSS，浅色 .zu-light 加深组，Ultra 连带 ✦）；写纪律每行至多 1 写/秒 row expando 记账、零新增定时器/监听/文档查询；词包补 12 条 {tps} 短语（long 相为主，math-physics/slacking/coding 三包中英双语 weight 3）。
     * → v444 卡片内嵌形态 track 空闲门（issue #452 规则 19；本批原立账 v441，与 v441/v442/v443 各批撞号，按合入顺序顺延 v444；报告者 Windows 11 打字与滚动「不跟手」，剥离注入后消失）：本机 CDP 取证定因——track 逐帧读几何，宿主每帧改 DOM 时把本帧的样式重算与布局强制进回调（1.3ms/帧、占主线程 7.8%，其中 87% 是嵌套的强制样式重算与布局；页内 A/B 暂停循环后整页样式重算总时间约减半、主线程任务时间约减 9%），是渲染端主因；100ms 心跳、两个 500ms 扫描（answer_rate_line 关闭时跳过重选择器全文档扫描）与每帧推送量级很小。修复：补挂对账仍每帧（纯 DOM 引用读取）；几何段在 cardMode 下按门执行——脏标（render 重建条面、applyBarTheme 切档、dedupBars 解除让位抑制）、cardMode 翻转、视口变化立即读，设置面板/子代理浮层/⋯ 菜单打开或视口保持期（400ms）内逐帧，否则 100ms 兜底对账（时钟回拨的负差视为到期）；条面 main 横向滚动只置脏标（渐隐提示下一帧跟随）；药丸与 below-card 悬浮形态不设门；mount 诊断追加 trackFrames/trackPasses；时钟回拨视为到期并作废保持期截止时刻。只动热文件。验证边界：取证与 A/B 都在本机默认主题上做（A/B 是暂停循环的近似，修复后未在真实宿主复测），报告者环境的绝对占比未测；报告者若用药丸或悬浮形态，本版预期无改善，需其确认主题并提供火焰图。
     * → v445 近 5 天提交复盘收口（两轮共 13 路并行审查 + 私有克隆变异复核；inject-main.cjs 为冷文件需完全退出重启，其余随热重载/热换生效）：①压缩标注执行模型名裸引不存在的 esc 抛 ReferenceError 被吞（自带 alt 的记录从该段起整块缺失），改走外层 gitEsc，并去掉测试里掩盖它的同名桩；②速度 Tooltip 降级帧（旧二元组 msl）：today/week 日行不再出假空态；叠加模型筛选时左卡如实显示整轮值主数字与真实轮数（不出空态、不伪造 0 轮）；请求数未知时占比列与筛选弹层计数显「—」、分布条不画（不再以 0 宽段配「<0.1%」）；③待替换包转存半程失败回滚：_publish_pending 任何异常（含硬中断）按盘面状态撤回新包并还原旧 journal（此前残留 journal 让手机补丁链永久 deferred 且提示「会自动完成」；rename 后已有旧 pending 的保留 journal，下次发布认领重发），SIGKILL 留下的无包空壳超龄回收；④千问额度链：授权地址只收 https 的 *.qianwenai.com、交出解析归一后的 href（拒 userinfo），slow_down 加长后沿用并封顶 30s（此前只翻一拍，服务端要求高于上限时会一直 slow_down 到超时），终态一律清地址，http_error 沿用当前间隔；手改或清空 token 一并作废设备登录留下的到期与账号，关额度即取消在途登录（state/cancel 仍应答），设置页登录轮询改代际号不再绑按钮节点、取消后提示「登录已取消」；取消后迟到回包不落盘、kill 定时器必清、负值窗口与 errorMsg 不进错误链是既有行为，本批补测锁定；⑤StepFun 选首个 remaining 可解析的桶、毫秒值须 ≥1e11、到期只认毫秒，Ollama until 同款；⑥拉模型与探测补 enc: 密文闸（不外发）与 redirect:error，zcode.z.ai 路由拉模型补 X-Device-Mid（缺头恒 400；设备号只发官方路由主机），带凭据的 fetch 结构锁钉死重定向策略；增强宿主公告、设置页手填 key 的拉模型与额度链读 provider_config 三处同闸（先裁空白再判密文）；⑦热更换代把旧代的「取消在途增强」带回新队列（不再被整表重置丢弃）；⑧git numstat 的路径计数表与 porcelain 的路径集合改无原型对象（__proto__、constructor 这类文件名是普通键，不再丢计数或拿到幻影计数）；⑨受管 worktree 根此前只认 ZCODE_DATA_BASE_DIR env（否则 HOME）：按 setting.json dataBaseDir 迁移数据目录后新建的 worktree 全不认，改为数据根在前、HOME 根兜底的候选表（迁移前后建的和没迁的都认）；⑩更新日志标题行的正则三次方回溯（4000 空格约 10 秒、65532 空格按外推约 70 分钟）改线性解析；⑪全部项目「项目明细」行补费用副行（narrow/tiny 收起费用列时数据不再消失）；⑫系统状态订阅 api.sysmonInterested 裸调 getScope 必抛被吞、项目路径恒空，改 api.getScope；⑬齿轮更新日志卡补进自有浮层豁免（窄分栏不再收条与复显循环）；⑭重启标记读失败不再当空标记删除、publishedAt 非法数值不销账，标记读不到时写入侧抛错不改写（按空合并会覆盖盘上旧通知）；⑮引擎补丁插入体改函数式替换（$ 序列不再被当替换模式展开）；⑯自动压缩切模式后状态行即时重查；补测：增强链主进程守卫（草稿上限、设置文件 0600 门、换目标不复用 Key、宿主来源地址校验）、桥短锁指纹重验与歧义守卫、engine patched_inconsistent 两道守卫、更新日志 6 个转义出口、悬停面板守卫夹具纠偏，两条真机桥用例加「宿主版本不等于登记最新版则跳过」。
     * → v446 速度格稳定占位（用户 /goal 规格）：条面速度格四档宽 12.6/10.9/7.2/2.75em 复用既有窄宽类与折叠段属性（零新增测量），外宽只随布局档位变、不随状态文字变；药丸两档 zu-speed-mid/tight 由 track 按卡片可用宽度升降；精简 chip 三档（12.4/9.7/6.6em）由 zuTsbTierSync 按宿主工具行真实空位选档（挂载当拍到位、宿主压缩让一档一次一档、降档后 2s 静默期防拉锯）；折叠富余判据改读 zuBarContentWidth()（旧 scrollWidth 判据从未成立）；全称两来源（aria-label 展示视图、data-zu-full 真实视图）；新增 overlay-speed-slot 43 例/探针判定 15 例/真实浏览器数据链用例，变异合计 62。
     * → v447 OpenCode Go 额度撤回按模型换算（issue #453，撤回 v385）：官方文档（opencode.ai/docs/go「Usage limits」）明示 Go 的付费模型共用一个额度、各模型「月度额度」只是整月单用该模型时的标价用量覆盖、请求按模型折算计入同一池，/console/api/go/status 的 meters（Go 档 12/30/60 美元）即该池本身而非「基线」。v385（issue #382）把模型月度额度当成独立池放大窗口总额并重算 percent，实报 Go 档总额被显示成 20/50/100（当前模型 deepseek-v4.1-flash），月窗真实已用 24.20/60=40.33% 被显示成 24.2%，月度额度 15 美元的模型窗口总额缩到 1/4、已用比例放大 4 倍（已用约 30% 钳成 100%）。本批：删除 11 分片 quotaOpencodeModelView 与 28 款模型快照表，quotaChipMode 与 chip.__zuQ 回到源数据原值（窗口 total、used、remaining、percent 不换算）；01 分片 tooltip 页脚去掉 modelBasis 模型口径分支、恢复「套餐池为账号级」固定页脚；额度链、协议、调度器零改动（模型不入键、不触发重查不变）。回归 tests/overlay-quota-opencode-model.test.cjs 重写为「原样展示」契约；参考实现 magpie planquota 同样只读官方 usage 端点的窗口百分比。
     * → v448 压缩标注变化行去前缀（用户规格「去除上下文变化：这个开头」）：11 分片 compSuffixHtml 的 L2 去「上下文变化：」/en「Context: 」开头——宿主压缩分隔线本身已表达压缩语义，数值行直接以水位变化起句，「减少/压缩消耗/耗时/由 X 执行」措辞不变；compaction-rows 用例断言同步。
     * → v450 设置行非 checkbox 控件右对齐（用户截图实报「悬停显示延迟」下拉停在标题左侧；v448/v449 已被并行批次占用，按合入顺序顺延）：设置行是 flex 布局，全局 order:2 只覆盖 checkbox——.zu-tip-hover-ms 下拉与 .zu-rst-cdh 倒计时阈值输入框没有 order 规则，停在 DOM 原位（标题文字左侧）；补各自 order:2 靠右（对齐 .zu-ctxov 与 v436 .zu-ac-pair 先例），下拉样式对齐 .zu-ac-mode（appearance:none + 自绘箭头 + 同款边框圆角字号），不依赖宿主原生 select 外观，两处下拉观感一致；overlay-settings 结构锁两条防规则再被删。
     * → v451 速度格图标与文字贴近 + 完成态紧凑占位 + 窄档按真实空位（用户两次实报截图：一「图标和文字应该贴近的，现在分开了」，二「还是很大的间隔，其次 t/s 也没了，看起来也不是紧张档」；speed-chip-stable-slot.md（git 历史）「稳定占位」修订）：①v446 把标签设成吃掉全部剩余空间、数值恒靠右，任何档位都是图标贴最左、数字贴最右（宿主实测宽裕档图标到数字空 56~124px）——改标签 flex:0 1 auto、空标签 display:none、删窄档/药丸紧张档/精简紧张档三处 justify-content:flex-end，图标/标签/数值/单位成组靠左（精简 chip .zu-tsb 同规则）；②完成态没有状态词，此前在紧凑/宽裕档占 131/176px（面宽只有约 76px），把用户状态条挤过临界掉进窄档又丢了单位——改任何档位都用 7.2em 下限的紧凑占位并保留单位（:has 判空标签，零 JS；内容比下限宽时按内容、不裁切）；③窄档下带状态词的面按真实空位定形态：空位 = 容器宽 − 其它格内容宽（不含速度格自身），空位 = 容器宽 − 其它格未折叠时的窄面宽（整条档位探针顺带量的第三档，与折叠状态和速度格自身宽度都无关），装得下中等占位 + FOLD_HYS 时条上加 zu-sp-roomy、显示状态词与单位，不够立即收成图标+数值（12 分片既有 250ms 窄宽检查内判定，无新增测量，切主题摘除）；④整条选档探针给完成态的空标签填占位文字，恒按有状态词的档位占位量自然宽（否则一轮对话里整条跟着升降档）。占位改按面类别恒定：走字、换工具名、位数变化不改宽度，只有状态词出现或消失时变（紧张档两类同宽）；外宽分档常量、折叠优先级与协调器零改动；位数变化时数值向右伸展、不再右对齐。
     * → v452 速度格面去「历史」标签与「≈」估算前缀（用户指示；speed-chip-stable-slot.md（git 历史） 面表修订）：数据库回退与完成态同面（无状态词，紧凑占位带单位），不冒充实时的区分仍在（无流光、aria/菜单全称写明「最近一段」、tooltip 回退卡）；子代理/生成中估算的数值去掉 ≈ 前缀，估算态靠「代理/生成」标签与流光区分；tooltip 与 aria 全称的措辞不变。
     * → v453 完成态紧凑占位下限 7.2em 收至 6.6em（用户实报「右侧空白的区域太多了」附三张截图；speed-chip-stable-slot.md（git 历史） 完成/紧张两表行同步）：v449 的 7.2em 按最坏情况「23:59:59」标定，对常见 70~150 t/s（四~五位数值）常驻 13~21px 右空白；改按「250.0 t/s」+约 4px 余量标定（12px 字号 79.2px、14px 92.4px），999.9 以内全部装在下限里、9999.9 与更宽字族按内容伸展不裁切；窄档带状态词面仍 7.2em，两类在窄档差约 7px（面类别差，与宽裕/中等档一致）。
     * → v454 生成中估算去「生成」标签（用户指示，接 v452 的去「历史」与「≈」；speed-chip-stable-slot.md（git 历史） 面表修订）：估算面与完成态/数据库回退完全同款（无状态词、紧凑占位带单位），生成中靠流光动画区分，子代理仍带「代理×N」标签；aria/tooltip 全称（「生成中… 估 X t/s」）与数据口径零改动。
     * → v455 速度格占位从固定档位改为内容自适应（用户第四轮实报「空隙还是有点大」附六张截图；speed-chip-stable-slot.md（git 历史）「稳定占位」契约改写）：宽度=内容，下限 6.6em、档位只留上限（宽裕 12.6em、紧凑/窄/药丸中等与紧张 10.9em、极窄 2.75em 仅图标），超长技能名在上限处省略、任何情况不推邻格；固定档位按最坏情况预留的 40~85px 内部空白归零（实测常见面 0~10px）。面类别宽差、zu-sp-roomy 宽度覆盖、完成态专用规则随之删除（roomy 保留窄档标签/单位的显示职责）；协调器、折叠、精简 chip 三档零改动。代价：状态词/数值/计时变化时占位随内容伸缩（用户接受），同格面内恒定。
     * → v456 速度格上限统一到速度态宽（用户定稿「最大不能超过速度态时的宽度」附三张截图：⚡130.6 t/s / 思考·2:43 / 执行·0.0s）：完成态内容自然宽 ≈95px（格 padding 7px×2+图标 14px 不随字号缩放），上限=calc(38px + 4.8em)（固定像素 38=padding 14+图标 14+gap 10 不随字号缩放，文本 4.8em 随格字号、留大字号/宽字体度量余量）——14px 格字号 ≈105px、12px ≈96px、11px ≈92px，任何界面字号都贴住速度态内容；数值本体各字号恒完整（unit「t/s」在 9999.9/子代理长数值下最多裁尾几像素）；带状态词面标签收缩省略（思…）；v455 按档位上限（12.6/10.9em）废除，zu-tight 与药丸中等/紧张改挂同款 calc
     * → v457 速度 Tooltip V3 热力图 token 行与数值贴右（用户截图规格51 至 v456 已被并行线本地占用，按合入顺序顺延）：本月日历/全部日历/周列/月列/日卡五形态的速度下方新增当日（月列为整月）Token 总消耗行（输入+输出，经 fmtTok 跟随万/亿开关）；数据链=zusage _speed_turns 可选键 tk（每模型 token，与 msl 对齐，仅多模型或含未入列 token 的轮携带）与 _speed_days 日桶第 7 位 tk=[当日输入,当日输出,每模型 token]（空日仍 6 个 0、msl 步长恒 5；每模型段只给多模型日的最近 90 天，最坏满帧 99.8KiB、贴近上限值域的库仍会略超 100KiB，见 spec §8），渲染端解包出 row.tok/model.tt、只选部分模型时按所选模型 tt 重算（任一未知即 null）、spd3Aggregate 同口径聚合；tok 未知（旧帧、筛选后无法精确归属、合计段非法）不出行、绝不估数；速度与 token 数值贴格右缘（日号仍左上、模型点右上，左卡表格不动）；格高与格宽按 CSS 容器查询分档缩字（只把 .zu3-hm-grid/.zu3-hh-grid 的格设为尺寸容器，日卡不设），过矮或过窄整行隐藏、速度永远保留；周列/月列窄格用紧凑写法（1234.57万作 1234万）；日卡/月卡加「Token 总消耗」行（输入·输出拆分仅未筛选时带），格 aria 补「消耗 X token」。
     * → v458 子代理窗格统计行（用户规格；本批原立账 v447，按合入顺序顺延）：sess_subagent_* 只读分栏的回答末尾也追加与主会话同款确定性统计行——03 分片伪 owner 观察器（sid 键：detRoot/getScope/statsFor/isCurrentTurn）接入 detOwnerOf 无归属回退，扫描/占位/富文本/诊断整套既有机制复用；身份取窗格自身的桥 scope 属性（远端或带工作区身份的窗格不认领，不借同窗本地实例的身份），store 按本地键精确直绑或走桥 v2 acquire 租约，生命周期搭 sharedTick/detOwnerOf 便车（零新增定时器/文档查询），主开关关闭与换代清理都释放租约；02 分片 noInst/isCurrentTurn/stale 三门对在册观察器放行（typeof 守卫，主会话实例走原门），存量轮（tracker 无记录）只给窗格最后一轮发请求且不插占位；取数带页面轮号（即用量行 parent_user_message_id，与 turn_id 不是同一套 id）：主桥走 token_rate --turn-ref，只认该会话内该轮号对应的唯一一轮、且 turn_usage 已有该轮终态行（完成、取消或出错）才出数，进行中/库未追上的轮空输出，不回退到最新一轮（没有轮号的子代理 sid 维持 --current）；latest_turn_id 对无 main_turn 行的会话在不带提问时刻的查询上补回退（排除压缩行，探测失败保持过滤，--current 路径不变；token_rate 根与插件副本同源）；inject-main 冷文件需完全重启生效
     * → v459 速度格全部格面固定宽 + 去右内边距 + 右侧间隙 +10px（用户第六轮实报四张截图「上述状态变化时，宽度不一致，还是有抖动」，并指示「去除右侧的 padding」「右侧空隙再增加 10px」）：v455/v456 的内容自适应区间 [6.6em, calc(38px+4.8em)] 留下抖动，宿主实测 14px 格字号 60.5 t/s=92.4、101.4 t/s=94.95、执行 0.0s=105.2，状态每切一次其余格跳约 13px；改 width:6.6em（速度态宽，任何格面同宽），右内边距 0（带状态词面挤进固定宽的前提，标签收缩省略 思…/执…），其后分隔线加 10px 透明左内边距（写进盒宽而非 margin：折叠判据 zuBarContentWidth 不计外边距），仅图标档取消间隙；药丸把右内边距改成右外边距保持条内间距；speedNeed 同源改 6.6×格字号+10；精简 chip 不动
     * → v460 速度格状态词与数值之间去掉「 · 」间隔点（用户第七轮三选一裁定「宽度不变，去掉间隔点」；备选是放宽 12~15px 保留间隔点）：v446 起宽裕档的「 · 」连内边距占 16px，固定宽 6.6em 里带数值的两字状态词一律省略成「思…」「执…」（v456 上限 105px 下标签盒只有约 37px、小于自然宽 44px，同样省略）；去掉后「执行 0.0s」余 3.2px、「思考 4:28」余 1.7px、「执行 59s」余 7.7px 全部完整，更长的（12:34、1:05:00、代理 28.8 t/s、英文 Think）才省略；无计时时不再有悬空的间隔点；删基础 ::after 规则与窄档/药丸中等的两条去分隔符规则，全部档位与精简 chip 一致
     * → v461 子代理面改为「子·X」（用户规格「代理 28.8 t/s 改为 子·X」）：固定宽里「代理 28.8 t/s」被整个省略成「…」；改为单字「子」+ 贴紧的间隔点 + 速率，不带单位（英文 Ag·X）；六字符数值（1286.5）带点放不下，退成不带点的「子1286.5」。数量不再上面——「子×N·1286.5」放不下会被省略成「子…」，全称（aria/菜单/tooltip）仍有 ×N。实现：zuSpeedFace 子代理分支标签按数值长度取「子·」或「子」、单位置空、面对象带 glue；zuSpeedFaceHtml 据 glue 给标签加 zu-sp-glue，06 分片用 -5px 外边距抵消 .zu-live 的 gap 让点与数值贴紧（实机截图对比过贴紧与留 5px 两种排法）
     * → v462 速度格左内边距也去掉（用户指示「左侧的 padding 也去掉」，贴的是默认条速度格 DOM）：默认条 .it.zu-speed:not([data-zu-speed-min='1']) 加 padding-left:0，图标贴格左缘（即状态条左缘，.zu-in 无横向内边距），.zu-live 可用宽 66.4px 变 73.4px（14px 格字号）；宽度仍是 6.6em、右侧间隙 10px，邻格不动。选择器用 :not(.zu-pill) 排除药丸——药丸有底色与 12px 圆角，图标靠这 7px/4px 左内边距离边缘；也没有做成「左内边距改左外边距」：药丸中等/紧张档自带 4px 左内边距，外边距抵消不了、会多推 7px。仅图标档保留两侧内边距
     * → v463 无计时面换四字说法（用户实报截图「执行」右侧空一大块，指示「优化为 正在执行」）：宿主 inputStreaming 行不写 startedAt，工具开跑前数值位为空、两字状态词只占 28px；带计时的四种面（thinking/toolgroup/skill 兜底/tool）在无计时那一刻把已登记的短状态词换成四字（执行=正在执行、读取=正在读取、思考=正在思考…，英文动名词 Running/Reading…），一出计时换回短状态词 + 数字。实现：07 分片 zuSpeedFace 前加 ZU_SPEED_NAKED 表（行 = 短 zh/短 en/无计时 zh/无计时 en，按当前语言的短标签查），zuSpeedFace 末尾在数值为空时替换。只改格面，aria-label 与菜单全称仍是 text；技能名、MCP 服务名、未登记工具名不换。实机量过四字 56px 在默认条与药丸各档都放得下，英文取药丸宽裕档也放得下的短动名词
     * → v464 长计时面不出文字标签（用户实报截图「思... 1:22:02」，问「为什么展示 思...」）：计时满 1 小时起紧凑时间写法从 59:59 变成 1:22:02 或 N天N时，数值自然宽由 39.7 涨到 45.7~52.8px（14px 格字号）；固定宽 6.6em 里扣掉图标与间隙后标签加数值只有 68.4px，两字状态词要 28px，数值不裁、状态词被省略成「思...」。带计时的四种面（thinking/toolgroup/skill/tool）在 elapsedMs 不小于 3600000 时标签置空（复用 .zu-sp-label:empty 的 display:none），只留图标加时间；格宽不变，aria-label 与全称不变。实现：07 分片 zuSpeedFace 末尾在无计时分支之后加一条 else-if，zuSpeedFace 与 zuSpeedFaceHtml 多一个 autoWidth 入参，精简 chip（11 分片）调用时传 true——chip 按内容定宽、中等档本就按 Think 23:59:59 标定，状态词放得下，不让位。换写法（1h22m 47.2px、N天N时 45.7px）同样放不下，所以不走换写法；英文较长状态词配五位计时的既有裁切不在本条范围
     * → v465 热力日历格宽裕放大档（用户截图：本月格数字四周大块留白，指示「有多余的间隙时适当调整速度和消耗数字的大小」）：zu3hc 容器（本月/全部日历格，spec §26）加只有 min- 下限的放大档 (min-width:56px) and (min-height:39px)，速度 .zu3-v 与全部日历 .zu3-cv 统一 9/12 到 14px、token .zu3-tk 两形态选择器重述 8/9 到 10px——两形态高特异性基础规则都要重述才放大得动；放大档与缩字档（带上界）和隐藏线（<N）范围不交、排在全部缩字档之前，39px 下界取最高缩字带 26.5~39px 的上界衔接；4/5 行月历（内容高 59.7/45.4px）与 5 行全部日历（40.4px）命中，6 行月历（35.8px）留在缩字带不放大，宽下界折算视口约 858px 以下不放大；自然宽真机 CDP 实测 14px 速度最长 46.7px、10px token「9999.99万」52.3px，距 56px 各余 9.3/3.7px；周列/月列（zu3hw）与日卡（.zu3-dcv 18px）不参与
     * → v467 回答末尾统计行补捞最新完成轮（用户实证：任务完成时不在会话，切回后回答尾末没有统计行）：主会话实例每次换绑（切会话/新标签）都新建 tracker（08 分片 createTracker），切回时从快照窗口补捞的完成轮恒非亲历（observedLive=false），且窗口头部行只有最近完成轮带真实 outputTokens、更早的恒 0——v86「非亲历+无有效输出静默不插」让这类轮永远无行（真机 diag 实证缺失轮清一色 line:none/live:0/out:0，亲历轮正常出行）。修法=该类轮在仍是实例活跃轮（isCurrentTurn，无更新轮顶替，--current 语义正确定位这一轮）且非压缩轮时，按既有 --current 通道发富文本查询（最小替身只带 sessionId），到达后下一拍经缓存穿越插入、不插占位——空回执不写缓存即永不插行（v458 存量轮同契约），用户新提问后 promptTs 前移、旧轮回执为空自然放弃；被顶替的轮仍由 flush notCur 门静默丢弃。只救「最新完成轮」，更早的缺失轮维持 v86 既有限制（turnRef 泛化属 inject-main 冷文件方案，用户裁定不做）；diag 行状态新增 backwait。规则「重启后历史轮」条同步改写，spec det-backfill-line.md 新建
     * → v468 增强记录面板失焦不与面板内点击抢跑（issue #476：点提示词增强出感叹号后，「最近增强记录」面板里的「设置」点不动）：增强按钮的 blur 原先直接 hideEnhanceTip——点过按钮后焦点留在按钮上，再按面板内任意按钮时 mousedown 先移走焦点，blur 抢在 click 之前把面板收成 display:none，click 落到下方页面，Footer「设置／查看全部历史／清空记录」整排失效，失败与警示相位同现（精简/默认/药丸同现，与样式无关；无头 Chrome 真实指针三样式实证）。修法同 issue #474 的速度 chip 齿轮：指针仍停在面板上（enhanceTip.matches(":hover")）时失焦不收，移开由面板 mouseleave 延迟收起接管；指针不在面板上（键盘 Tab 离开）照旧即收，无 matches 的降级环境不变。规格 prompt-enhance.md（git 历史） 增强历史记录条与验收 11
     * → v469 精简样式设置入口补回（issue #474：精简下速率图标悬停卡是速度整卡，「打开设置」只在无轮表的回退卡里，正常用过一轮后设置面板打不开）：精简速率 chip 调 spd3RebuildOr 时传 cfgBtn，整卡标题「生成速度」后出一枚齿轮图标按钮 .tps-cfg（图标同状态条 ⚙，用户裁定「改为设置图标，和底部状态栏的一样」；点击走 tpsTip 既有委托开面板，同 chip 右键）；默认/药丸条面的速度卡不传不出；面板说明与用户指南改述。chip 的 blur 收卡加「指针仍在卡上不收」门（用户实报：先点 chip 再点齿轮，mousedown 移走焦点，blur 抢在 click 前收卡，面板打不开；实机追踪证实）。同代（用户截图「现在的太宽了」）：精简 chip 三档宽度由固定宽改为上限 max-width——按内容定宽、不超过当前档位（12.4/9.7/6.6em），完成态不再给状态词留空位；档位判定与窄窗让位不变
     * → v472 增强提示词读取失败分流 + 本卡内选框（issue #477：输入框里有可见文字，点增强却提示「先输入内容再增强」，报告者反馈重启后恢复；本批原立账 v469，v466 至 v469 已被并行线占用，v470 与 v471 也已被并行线立账，按合入顺序顺延）：旧实现只取卡内第一个 v4-composer-input，且找不到节点、桥未就绪、getText 抛错、桥读空、真空草稿五种状态并成同一句提示。改为只在本卡内选取（实例绑定的输入框可见即用，否则卡内首个可见节点，再回到被折叠的绑定输入框，最后卡内首个隐藏节点），不外扩到页面，按几何就近取页面内输入框会选中相邻分栏的那一个，把别栏草稿发给模型再写回去（首轮审查夹具实证）；五种状态各给真实提示：找不到节点提示未找到当前输入框，桥未就绪提示输入框暂不可读并给出重试与完全重启指引，读取抛错提示读取草稿失败，桥读回为空而节点自身 DOM 文本非空提示未能读取输入框里的草稿并给出重试与完全重启指引（宿主 E2ELexicalInputBridgePlugin 在编辑器根节点缺失时回退绑到页面第一个同 testid 节点并覆盖已有桥；报告者主张这是成因，触发条件无现场证据），真空草稿仍提示先输入内容再增强；回包时输入框不可读或读取抛错改提示本次结果未应用；DOM 比对只判空，不解析、不外发
     * → v473 团队套餐增强失败文案带环节（issue #481：团队套餐点增强恒报「当前套餐暂不支持增强」；本批原立账 v469，v469 已被 issue #474 占用、v470 与 v471 已被并行线立账、v472 属 issue #477，按合入顺序顺延）：根因在主进程 model-puller 的团队 PAT 三步换发——第②步在 api_keys 列表里要求条目带 apiKeyId 字段，线上条目没有这个字段（issue #481 报告者抓包，维护者未用真实团队账号复核；密钥 ID 在 apiKey，宿主 ProjectAccessTokenClient 同款读 apiKey），团队密钥恒找不到、换发在本地就断掉，而所有失败分支静默回 plan_auth，渲染端一律显示「套餐不支持」；连带 expiresAt 是秒级时间戳却直接与毫秒时钟比较，PAT 记忆永不命中，每次增强重跑三步。修法：主进程侧（model-puller 与额度链 ensureTeamPat 同批）两链统一把条目 apiKey 当密钥 ID 查找与拼 URL，expiresAt 小于 1e12 视为秒换成毫秒（离谱值按缺失处理，密钥 ID 为路径段保留写法时拒发），每个失败分支回固定环节码（selection、token，customer、keys、pat 三步各分 http、mismatch 或 missing、shape，另有 network），HTTP 类另带状态码——只含环节与性质、不含任何凭据；增强回执新增 kind team_auth 加 reason 与 status，并落一行只含环节码的日志。渲染端（本代）：工具栏增强与设置页测试区共用 enhanceTeamAuthText，把环节码本地化成「团队凭据换发失败（第 N 步…，HTTP 状态码）」，表外码工具栏回落 error 短语、设置页测试区回落通用失败文案；plan_auth 文案与非团队源不变。夹具改成线上同形（12 字段、无 apiKeyId、秒级 expiresAt）。规格 plan-glr-credential.md（git 历史） 团队条目与 prompt-enhance.md（git 历史）
     * → v474 生成速度估算只计真实生成（issue #483：生成中切换窗口或会话后速度格一瞬间虚高数倍、约 2 秒回落，维护者本机在来回切换会话时复现；本批原立账 v473，v473 已被并行线立账，按时间线顺延）：切换会话必重挂，主会话实例新建 tracker，校准比例回到默认 2。真机实证（macOS、ZCode 4.0.0）：冷会话新建 tracker 的首个快照是尾 60 行，窗口随后一步从 60 行回填到 288 行，被压住的增量帧 71ms 内涌入 43 个 seq；单纯隐藏窗口与主线程卡顿 3 秒不产生这类增长。四条加固：不是这段时间生成的字符不计入速率分子（此前没见过的旧行按出现时的长度不计，出窗后回来的行按它回来时或出窗时的长度取更保守的那个），校准分子仍计入；tracker 建立 300ms 内每一帧字符增长的入库都改作新基线（逐条与合并入库一视同仁，不按帧间隔判，首个读数因此晚到约半秒），昂贵会话的第一个合并入库可能落在这段之后，放宽到建立 1.2 秒内、只做一次，换会话、换纪元与 clear() 后重新起算；字符数比上一条快照少就沿用它下降前的速率一个采样窗（2 秒），保持窗随每次下降重新计时，窗结束后 400ms 内与新基线不满 200ms 期间继续沿用，再回到正常计算，窗结束 400ms 之后才等来下一条快照的保持作废、不回显旧速率，输出已停 500ms 以上才来的下降不沿用，窗内再次下降续期时不看停了多久；校准比例按会话 sid 记在模块级，重挂时沿用。采样窗、最短 200ms、停更 2 秒判陈旧、迟到投递按窗口平均等既有口径不变。报告者的两条根因主张经核对都不成立，没有按它们去改宿主侧成因：他推测的「切回后行文本短暂缩水」在本机 5233 条通知里零出现，没有证实，字符数下降只做了上面这条防御性的保持窗（假时钟模拟约 1500 个缩水场景，读数稳定在真实值）；「校准被尾窗截断」不可达，tracker 要求 turnHeader 在窗口里，header 在则整轮的行都在。规格 live-rate-estimate-robustness.md（git 历史）
     * → v475 精简速率 chip 紧张档不空白（用户实报截图「精简模式下，如果空间不够了，可以折叠 git chip、而不是把速度 chip 给隐藏了」；原立账 v470，按合入顺序顺延；排查证实速度 chip 没有被摘除，窄窗下它落在紧张档，而紧张档无条件去掉状态词与单位：只有状态词、没有数值的面——后台智能体在跑时合成的「正在派发」、工具已启动未开始计时的「正在执行」等——只剩左右内边距，成了约 12px 宽的空壳；截图像素量得「电脑操作」到 Git 图标的空隙 34~37px，等于空壳 chip 的 33px、不等于无 chip 的 17px）：06 分片紧张档拆成两条规则——单位照旧隐藏，状态词只在数值非空时隐藏（.zu-live:has(>.zu-sp-val:not(:empty))），数值为空保留状态词；四字说法整枚 chip 约 69px，在 6.6em 上限内，不多占空间，Git chip 等级与档位判定不变；长标签顶到上限照旧省略。速度 chip 不新增「空间不够就摘除」的路径
     * → v476 精简速率 chip 会话均兜底面（用户裁定，承接 v475 排查时发现的相邻行为；原立账 v471，按合入顺序顺延）：有会话均而没有最近一段速度、也没有实时视图时，chip 面按 v298 裁定留空——chip 没有图标，留空就是任何档位都只有内边距的空壳（节点仍挂着，它是精简模式右键设置入口）。改为显示「均 X t/s」：11 分片回退态在最近一段速度为 0 且会话均大于 0 时给伪视图传 avgFace 并取会话均作数值，07 分片 zuSpeedFace 据 avgFace 出标签「均」（英文 Avg）、面对象带 avg、zuSpeedFaceHtml 给标签挂 zu-sp-avg 类；档位色按会话均，aria-label 写「生成速度 会话均 X t/s」。有最近一段速度时仍是 v298 的面（最后一轮真实速度、不带「均」）；tooltip 不变。紧张档去标签规则对 zu-sp-avg 不生效，窄窗显示「均X」，会话均不冒充最后一轮速度。状态条速度格同一状态仍是有图标无数值的格面，不动
     * → v477 速度格空数值位不占位（Windows 兼容审查实测；原立账 v477）：无计时面只有标签，空数值 span 却仍吃 .zu-live 的一个 5px gap。zh-CN Windows 上 system-ui 解析为微软雅黑 UI（拉丁字母与数字也走雅黑，不是 Segoe），英文动名词自然宽超过 v463 标定的 ≤ 约 55px@14px（Running 59.5px、Reading/Sending 57.5px、Loading/Starting 56.6px），11px 界面字号 + 药丸宽裕档标签可用 44.59px，「Running」「Sending」「Reading」被省略成「Runni…」，真实浏览器契约「untimed four-character labels are never clipped」在 Windows 上恒红（此前被 Chrome 夹具在 Windows 上起不来掩盖）。固定宽速度格里 .zu-sp-val:empty 与 .zu-sp-label:empty 同款 display:none，标签可用 49.59px；精简 chip（.zu-tsb）按内容定宽不动，带数值面没有空数值位，间距、格宽 6.6em、字体与档位判定都不变。带数值面的标签在雅黑下仍按 v459「放不下时收缩省略」（11px 界面字号下「思考 4:28」差约 0.9px），Windows 余量记入规格。规格 speed-chip-stable-slot.md（git 历史）
     * → v478 窄档与药丸紧张档只在数值非空时去标签（v475 精简 chip 同款语义搬到条面，用户实报截图「速度格只剩扳手图标，其余全空」）：默认条窄档（.zu-narrow）与药丸紧张档（.zu-pill.zu-speed-tight）原规则无条件 display:none 标签与单位、只留数值——只有状态词、没有数值的面（后台子代理派发中的「正在派发」、工具未开跑的「正在执行」，正是 v475 在精简 chip 上修过的同一批面）数值为空，格面只剩图标+全空，分隔线紧贴图标。修复=两条去标签选择器加 :has(>.zu-sp-val:not(:empty)) 条件，无数值面保留标签（四字说法 v463 在最紧档放得下），有值面与计时面窄档行为不变；与 v477 的 .zu-sp-val:empty{display:none} 互补（:has 按 DOM 内容匹配、不看 display），空数值位不再悬 5px。活页面离屏夹具实证窄档/药丸紧张档「正在派发」显示、计时面与数值面不变
     * → v479 本月视图月份导航（用户规格）：时间「本月」图表头右端的统计区间 chip 换成月份胶囊 .zu-sv3-mnav（前后切月；点月份文字唤起月历弹层 .zu-sv3-mpop 直接选月；皮肤参照宿主 EndDatePicker），可回看历史月份的日均生成速度。core：sel.mon 所选月；月窗右端收在月末 min(下月 1 日 0 点减 1 毫秒, now)——整体均值与模型分布从时间窗过滤后的整池算，历史月右端不收会把之后的月份一并算进去；an.mon 给出有效月份与导航下界 lo（全部范围取 speed_days 首个非空日行与轮表最早一轮的较早者——不是固定 550 天窗口起点，否则会让人翻到一串必空的月份；其余范围取范围过滤后池最早一轮；sel.mon 越界钳到最近可看月）；全部范围用混合数据源（用户裁定）：轮表完整覆盖所选月时只用轮表，覆盖不住（已截断且最早一轮不早于月首）才改用 speed_days 日行池，约 550 天可回看。view：胶囊只在月视图出现、原区间全文降为 title；空月不走空态接管（保留日历与导航，原因由通知行承载——否则胶囊随图表头被替换，用户困在空月上）；时间 Tab 与左卡标题带月份（跨年才带年份）、图表标题带年月。wire：四类动作的状态机 spd3MonthAct 单点实现（06 主卡链 spd3Activate 与 01 精简链 tpsSpd3Activate 共用，不各写一份），SPD3_MON 侧信道带出当前卡的有效月份，弹层锚定走 spd3MonthAnchor；焦点归位走 spd3MonthFocus 且只在键盘路径做（指针按下触发的重建后卡内焦点留不住，实机探针实证）；月历弹层与筛选弹层互斥（双向），点弹层与胶囊之外即收（被点控件照常处理，spd3MonthOutside），Esc 同层收起并把焦点归还月份文字；切 Tab 收弹层、所选月保留，整卡隐藏时弹层态复位，会话切换复位。顺带修复（实机取证）：「模型筛选」标签入口在两链委托白名单里按无人使用的类名匹配、自 v390 起点不开，没有「+N」时筛选弹层完全打不开——白名单改认 [data-sv3-fopen]。Python、快照协议、inject-main.cjs 零改动。
     * → v480 输入桥记忆与归属凭证（issue #501「输入桥记忆与找回」）：v1.5.24 上输入框有可见文字、点增强仍提示「输入框暂不可读」，即节点在、桥没了。宿主 4.0.0 渲染包静态核实（字节与报告者所读一致）：Lexical registerRootListener 注销时以 (null, 当前根) 回调一次，E2ELexicalInputBridgePlugin 的监听回调先 detachBridge(前根)，再 attachBridge(resolveInput(null))——后者退回 document.querySelector 取页面首个同 testid 节点并覆盖其上已有的桥，effect 收尾的 detachBridge(attachedInput) 再把桥对象与 data-e2e-lexical-bridge 一并删除；卸载任一编辑器都会误伤幸存的输入框（编辑器仍以它为根、草稿仍在），宿主补挂轮询找到节点即停、不再重挂，此前只有编辑器重新挂载或重启才恢复（与 #477 报告的「重启后恢复」吻合）。宿主没有重挂入口，插件按归属凭证找回：见过「就绪且确属本节点编辑器」的桥记进页面级 WeakMap window.__zusageEnhanceBridges（按节点索引，热更换代与多实例共享；按钮对账点每拍顺手记实例绑定的输入框，点击与回包解析时记当前选中节点），桥丢了再按同一凭证核对后取回。凭证：沿输入节点的 React fiber 上溯（限深 24）找 LexicalComposer 的 context Provider（memoizedProps.value=[editor, config]，真机 4.0.0 实测距输入节点 5 层），editor.getRootElement() 就是该节点，且桥的 getEditorState() 与 editor.getEditorState() 是同一对象（桥只闭包自己的编辑器）。三种判定：凭证成立则照用并记住；判明是别栏的桥则不用它，改取记住的本节点的桥，没有则提示与桥未就绪相同（不把别栏草稿发给模型或写回别栏，v472 残留「桥非空而读到别的编辑器草稿不判」随之收窄为「无从判定时不判」）；无从判定（无 fiber、找不到 Provider、编辑器根不是该节点、桥没有 getEditorState）则沿用 v472 口径照用，不记住、不找回。取回时重新核对（节点被别的编辑器复用即不成立）；从不改写宿主节点上的桥属性。报告现场是否由该链触发无实测（本仓库只在夹具里确定性复现宿主清理，未在真机制造故障现场）。Python、快照协议、inject-main.cjs 零改动。
     * → v481 子代理面板左列运行中标识与计数同源（用户实报「顶部 2 个子代理运行中、左列看不出哪个在跑」）：左列此前只对库中无记录的纯新会话（rec===null）渲染 zu-spnav-live 估速行，已有完成请求、正在跑下一请求的任务（快照 list 项 active=true，zusage 30 秒窗口）在左列与已完成任务同貌——明细页 meta 早在消费 active，左列没接，且估速行本身在槽位未绑时是空串、思考期是「估算中…」，纯新会话也可能整行不可见。新增 subPopIsRunning（rec===null || rec.active；旧快照无 active 字段按不运行降级）作唯一判定：左列运行中任务名前加 6px 绿点 .zu-spnav-dot（同顶部 zu-spstate.run 与底部 chip 的绿点语言，暗 #3ecf8e、亮 #0c8a63），估速行渲染条件从 rec===null 扩到该判定，明细页 meta 的 r.active||rec===null 同步收敛到它；顶部「N 个子代理运行中」与 sig 里的 runN 从「3 秒内有估算速率的槽位数」改为左列同源的运行中任务数（subPopRunningCount 改收 items，槽位信息经 subPopItems 的 rec===null 项流入）——思考期无字符流不再少报或显示「暂无运行中的子代理」，底部 chip 的合计速率链（subRate.sum）不受影响、仍按速率新鲜度走；subRateTickPanel 的 .subrate 选择器扩到 .zu-spnav-live，左列估速文案（估 X t/s／估算中…）随 800ms 逐拍刷新（此前只在面板重建时写一次）。快照协议、Python、inject-main.cjs 零改动。
     * → v482 模型选择器峰谷倍率徽标（BigModel/GLM Coding Plan 套餐）：宿主模型选择器弹层每个模型行右缘显示当前时段额度消耗倍率（GLM-5.4 非高峰 0.67×/高峰 2×、GLM-5.3 1×/3×、GLM-5.3-Flash 0.4×/1.2×），按快照生成时刻 Python 判定的时段显示单值、title 带双档全貌（「高峰 X× · 非高峰 Y×（额度消耗倍率，高峰：周一至五 14:00–18:00）」）；系数未收录模型不显示（Highspeed 等；FlashX 初版未收录，后补体验版系数=flash×2.5，口径见 peak-valley-time.md（git 历史））、start-plan 排除、弹层打开中跨 18:00 不实时变（均维护者拍板）。口径单一来源=快照新顶层 peak.glm_plan 段（token_pricing.peak_snapshot_segment 纯函数现算 is_peak/next_change_at/factors，与 speed_history 同门控：serve 非 lean 与桌面 json 带，CLI 报表/MCP 不走 snapshot() 零影响，中继 lean/远端子查询/远端投影不带），overlay 侧零时段规则、JS 不重写系数表。行级门控三段回退：最近祖先 data-model-provider-key（值 registry-provider:<providerId>，编码套餐账号 providerId 即 quota 链 account: id，ZCode 4.0.0 app.asar 静态取证）剥前缀按 account:+bigmodel/zai+-coding-plan 判定，缺失时回退行 testid value 首个 / 前段，再回退本 pane effectiveQuotaProvider；模型名取 testid value 首 / 后段（registry 模型 name=modelId），缺失时回退首 span title、再回退整行文本，小写化后与 factors 键精确等值匹配（不用子串——防 GLM-5.3-FlashX 误命中 GLM-5.3-Flash，未收录必须不显示）。非对称多实例语义：门控不过的行整体 no-op 绝不摘除（多分栏多实例并发扫描同一弹层，防非 GLM 实例扯掉 GLM 实例刚挂的徽标），摘除与原位更新（React 复用行 title 整套换，防内容漂移）只由门控通过者驱动。接线复用 12 分片 hcObserver rAF 即时 + heavy 600ms 兜底，不新增监听器；徽标 data-zusage-peak 标记幂等，随弹层关闭随宿主 DOM 销毁，dispose 零新增。UI 按维护者参考图：行右缘、margin-left:auto 文档流内追加在行内徽标容器末尾（✓ 为 absolute right-2 在 pr-8 padding 区，零重叠）、calc(var(--ui-font-size,14px)-2px) 弱化小字。引擎改版锚点失配则静默失效（锚点清单在 spec）。
     * → v484 倍率徽标数值排版（真机首版反馈「丑陋」，对照维护者参考图）：首版按尾零裁剪（2×/3×/1.2×）各行宽窄不一、左缘参差，且 -2px 缩小字号在行文本旁显得瘦弱、离选中 ✓ 太近。改为恒两位小数（2.00×/0.67×/1.00×）+ tabular-nums 等宽数字成列右对齐、字号随行文本（去掉 font-size/line-height 覆写）保持弱化灰、padding-right 2px 改 6px 与 ✓ 留出呼吸空隙（✓ 仍在 pr-8 padding 区 absolute right-2，零重叠不变）。规则/门控/数据链零改动（model-peak-factor-badge.md（git 历史） 同步 UI 节）。
     * → v485 子代理面放得下就带单位（用户规格「需要展示 子·138.9t/s，展示得下的时候不要隐藏 t/s」；本批原立账 v480，v480/v481 随并行批次先行合入，v482/v484 属峰谷徽标批次 PR#507 先行合入，按合入顺序顺延 v485）：v461 的子代理面恒不带单位，但实机 CDP 量宽（14px 格字号、.zu-live 73.4px，克隆换面量矩形）显示多数常见值装得下。07 分片 zuSpeedFace 子代理分支改为：≤4 字符数值保留点 + 单位「子·28.8t/s」（实机余 8.1px）；5 字符数值（138.9/101.4/12.9k 这类）带点会把标签压成省略号（「子·138.9t/s」标签 -9px，正是 v461 修掉的病），点让位给单位出「子138.9t/s」（余 3.5px，12.9k 约 4.8px）；≥6 字符维持 v461「子1286.5」不带单位。单位与数值贴紧：面对象带 unitGlue，zuSpeedFaceHtml 给单位挂 zu-sp-unit-glue，06 分片 margin-left:-5px 抵消 .zu-live 的 gap（与 zu-sp-glue 同款、镜像成对）；药丸左内边距吃掉余量（宽裕 7px 下五字符面裁尾 3.5px），药丸按该类隐藏单位、维持 v461 面。精简 chip（autoWidth）按内容定宽：面模型恒带单位、点仍按数值长度取点。数值为空的守卫分支（无新鲜速率）维持「子·」不带单位；aria-label / data-zu-full 全称本就含 t/s，不变。窄档/药丸紧张档既有去单位规则自然兼容（display:none 后负外边距无副作用）。overlay-speed-slot 面断言与 glue 镜像锁（含全文唯一与原文双锁）、overlay-pill-theme G() 夹具与 glueVis 行为断言、speed-slot-live-probe(.py/.js) 面清单同步；speed-chip-stable-slot.md（git 历史） 补 v485 节与量宽数据
     * → v486 项目菜单「在 Finder 中打开」（用户规格初设「打开文件夹」，后按用户提示完全参照宿主任务菜单原生同名项改纯渲染端）：宿主项目侧栏两类菜单各注入一枚「在 Finder 中打开」（文案随 navigator.userAgent 平台分支跟随宿主 appHeader.openInFinder/openInFileExplorer/openInFileManager 三平台措辞）——右键菜单逐个跟随 virtual-project-context-files-N（textContent 首个「 · 」后即根路径，多根一一对应；克隆同菜单项只借外观、剥宿主身份属性），「…」下拉经 content 的 aria-labelledby 找触发按钮、closest 项目行、React fiber 上溯（≤48 层，真机实测行元素 36 层）取 memoizedProps.project.roots[].rootPath 首根（SOt 层 paths 备选；与宿主行内「查看文件」按钮 M[0]?.run() 同取首根语义），任一环节取不到 fail-closed 不注入；本地/远程甄别=项目行外层 section 的 data-project-host === "local"（真机本地恒 "local"，属性缺席视为不注入），右键菜单来源行靠 document 捕获阶段 contextmenu 监听在菜单打开前记录（ContextMenuContent 不回指触发行，记录有效期 8 秒）；点击直调宿主 preload 桥 window.zcode.openInFileManager(path)（与宿主任务菜单原生项同一 IPC zcode:open-in-file-manager，真机 4.0.0 实证桥函数在场），随后向菜单派发 Escape 关闭（非 Radix collection 成员，宿主不会因选中收菜单）；桥缺失整链不注入（渲染端自证，无能力标记协议）。新分片 05-project-open-folder.js（外层闭包，菜单是文档级对象不进 spawnInstance）：MutationObserver 只挂 body 直属子节点（Radix portal 容器层，聊天流式变更不触发）rAF 去抖扫描，重注入后立即补扫一次；disposeOverlay 增 zuOpfDispose typeof 守卫调用（disconnect + 取消在途 rAF + 摘除 contextmenu 监听）；弹层关闭注入项随宿主 DOM 销毁零摘除路径；回执失败 FATAL.openPathErr 计数不弹 UI；悬停高亮自补（Radix 只给 collection 成员发 data-highlighted——mouseenter 自挂同款属性并清同菜单宿主项的残留高亮、mouseleave 还原，复用克隆来的 data-[highlighted]:bg-menu-hover 样式）。inject-main.cjs、快照协议、Python 零改动。
     * → v487 上下文容量弹层分项构成增强（用户拍板「建议 1 加具体 token 数 + 建议 3 悬停大白话说明」，格式「24.28万 · 74.7%」（数值经实例 fmt() 输出），⚙ 通用独立开关；context-breakdown-enhance.md（git 历史））：①Token 数补充——从就近上下文触发器 aria-label 解析已用总量 used，按各构成行右侧百分比折算 round(used*pct/100) 并经实例 fmt() 格式化（自动跟随万/亿与强制 K/M/B），在百分比 span 前幂等插入 .zu-ctx-bkd-tok（弱化灰+tabular-nums，「24.28万 · 」）并由其接管 margin-left:auto；百分比按数值解析（兼容小数逗号的 locale，如「74,7 %」），展示串照抄宿主原文；②悬停大白话说明——按宿主 7 类构成标签（消息/其他/系统工具/MCP 工具/技能/系统提示词/工具提示词，中英双语）标记 data-zusage-bkd 并在 body 容器委托 mouseover/mouseout，悬停即在行上方/下方弹出文档级单例 .zusage-ctx-bkd-tip 说明该项真实构成与减负建议；③开关 zusage3.ctxBkd（⚙ 通用「上下文构成明细增强」.zu-ctx-bkd，缺省开，仅显式 "0" 关），关闭即摘除已注入节点与属性并收起气泡。气泡是纯说明、指针穿透（pointer-events:none，不挂指针/键盘监听）：它挂在 body、不在宿主 hover-card 的 DOM 子树里，拦截鼠标会让宿主在指针进入气泡时关闭弹层（真机实证，往上挪一行撞进气泡同样会关）；气泡里的路径（指令规则、技能目录、记忆索引 <home>/.zcode/cli/memories/projects、内置引擎）只展示、不可点击；技能目录取自技能工具输出，只有落在 home 或工作区之下才展示；「近期已用技能」取自会话快照尾部窗口，不等于整个会话；弹层 body 上的委托标记带代际，热重载后新代重挂。
     * → v488 上下文构成说明气泡侧边停靠与悬停保活桥接：气泡改为紧贴 [data-slot="hover-card-content"] 左右两侧（右优先 4px 重叠无缝隙、放不下放左侧），不再遮挡上方分项行；移除 pointer-events:none，恢复 .cb-path 点击调用 openProjFolder 打开对应目录；showCtxBkdTip 对同一行锁定坐标（防宿主关闭动画抖动甩出鼠标），捕获阶段拦截 pointerout/mouseout 向宿主隐藏「移入气泡」的离开事件（气泡 mouseleave 且离开主浮层时再补发离开事件），移入气泡时气泡与宿主上下文浮层均保持打开。
     * → v489 筛选弹层「点外即收」补实现（用户实报：点搜索模型浮层之外不关闭；spec §14.1 初稿「外点关闭（既有）」失真——v390 只落地 Esc 与 toggle，外点从未实现，规格一并改准）：wire 新增 spd3PopOutside（与 spd3MonthOutside 同构——筛选弹层开着且按下点在 .zu-sv3-fpop 与两枚 [data-sv3-fopen] 入口之外即置 open=false、清搜索词并返回 true，只改状态由调用链重绘），06 主卡链与 01 精简链 tip pointerdown 委托在月历外点判定之后接入并各自重绘，被点控件照常由各自分支处理；fopen 入口豁免（否则外点收起后 toggle 分支再翻转回打开）；整卡隐藏复位补齐（08 hideTip 与 01 hideTpsTip 在 mpop 复位旁同步复位 pop，重开不残留；搜索词仅在 Esc/外点/toggle 三个主动关闭路径清空，随卡隐藏保留）。
     * → v490 模型选择器高峰期显著提示与时段/来源气泡：当 is_peak 为真且弹层内有门控通过的 GLM 编码计划模型行时，在 [data-composer-model-list] 正上方（无该列表时回退首行前）挂载 .zu-peak-banner（「⚡ 当前为高峰期 · 高峰倍率生效中」），行右缘倍率同步高亮为 --color-warning + 500 字重（非高峰恢复弱化灰与 400 字重并摘除横条，门控不过实例保持 no-op）；悬停/聚焦横条弹出纯 CSS 显隐的内部气泡 .zu-peak-pop（带 ::before 悬停桥接，零新增监听器/零 body 浮层），标明高峰时段（周一至周五 14:00–18:00 北京时间）并附可点击来源链接「来源：BigModel 官方套餐用量说明 ↗」（走 window.zcode.openExternal 优先、window.open 兜底，阻止冒泡防关弹层）。
     * → v491 药丸悬浮区滚动内容裁剪（issue #517）：ZCode 4.0 起消息滚动列表（[data-testid="v4-timeline"]，composer 以 sticky 悬浮其内）内容延伸到视口底、从悬浮条背后穿过（v143 让位只顶卡不裁内容）——悬浮形态（药丸+兜底）在 track 定位拍按裁线 min(条上缘, 卡下缘) 给所属 pane（composer 最近 v4-pane-shell-* 祖先，miss 回退全文档单列）的 v4-timeline 写 clip-path inset(0 0 Xpx 0)（每帧幂等，X=容器底缘−裁线；找不到滚动容器自然降级不裁；clip-path 只裁绘制、不改 fixed/absolute 后代定位基准，4.0.0 实测 timeline 内无 fixed 后代），条隐藏（hideBar）与让位归还（releasePads，切档/换卡/销毁共用）同步解除裁剪。
     * → v492 上下文洞察扩展的两个入口：「上下文容量」弹层在压缩按钮左侧并排挂「上下文明细」按钮（.zu-ext-ctx-btn，各占一半宽，经主桥 open-ext-view 动作唤起扩展视图，宿主无该入口时不注入）；⚙ 设置面板顶部挂两颗快捷按钮（.zu-ext-quick：当前会话明细 / 全部会话洞察），点击走同一动作
     * → v493 子代理窗格亲历完成轮不再显示「本轮统计不可用」（用户实报）：宿主投影只给主会话轮（query_source='main_turn'）的轮头累计 outputTokens，子代理会话的轮头从不带该字段（tracker 读数 outputTokens=null），开着窗格看子代理跑完的那一轮此前被 v74 当成「真实零输出」——插「本轮统计不可用」且不查库，而库里该轮数据齐全。03 分片新增 zuSubDetHeaderNoOutput（观察器 owner + tracker 已完成 + 亲历 + outputTokens 为 null），这类轮按纯富文本轮处理：缓存命中直接插富文本，未命中且非压缩轮即发带页面轮号的请求（不限窗格最后一轮），不插占位、不插「不可用」；已插行在缓存条目淘汰后走 v86 keep 分支原文保留。outputTokens 为 0 的轮、非亲历轮与主会话实例行为不变（subagent-turn-stats-line.md（git 历史） 规则 13）
     * → v494 ⚙ 设置面板撤掉上下文洞察扩展的两颗快捷按钮（用户决定，设置面板不放功能入口）：v492 在设置面板顶部挂的「当前会话明细」「全部会话洞察」（.zu-ext-quick）按用户要求移除；这两个功能的入口保留左侧主导航、右侧边栏新标签页、容量弹层「上下文明细」按钮与 /context 命令。06 分片的按钮与样式、09 分片面板点击委托里的 fiber 直开与 open-ext-view 回退分支一并删除，容量弹层按钮的同一链路不变
     * → v495 近三天提交的 Windows 兼容性审查修复：①项目菜单「在文件资源管理器中打开」的来源行改为按下即记录（pointerdown：鼠标右键、触控与笔）、contextmenu 记录后补排一次扫描（幂等）、落在已开菜单里的 contextmenu 不清记录——contextmenu 在 Windows 上松开时才派发，当前宿主（4.0.0 引擎包实证）的鼠标右键菜单在 contextmenu 里才开所以未断链，宿主若换成按下即开的实现就会「菜单先挂载、扫描先跑、记录后到」；触控与笔的长按菜单由定时器打开、不保证派发 contextmenu，此前取不到来源行；路径形态补认 Windows 原生 UNC 与 \\?\ 长路径前缀（网络共享做根的本地项目此前不出项）。②上下文明细气泡的「内置引擎路径」在 Windows 渲染页地址（file:///D:/…）上归一成反斜杠路径，不再与同气泡内其它路径正反混排。③.zusage-ctx-bkd-tip 登记进 isOwnOverlay（v487 漏了四处登记的第 ③ 处，窄分栏里盖住输入框中心会收条→复显闪烁）
     * → v496 远控页面保留旧格式帧的升级提示：00 分片移动上下文对「无目标」（taskId 为空串）的旧格式 upgrade 帧不再一律改判为等待态——页面已选中会话时同样显示「请更新桌面插件」的全局升级提示（该提示不带任何统计，不跨会话带出数据；带目标且与当前分栏不符的帧仍为等待态）。09 分片同步只读提示文案：远控页面的推送开关只读且不显示桌面当前值，指引到桌面用量状态栏 ⚙ 的「移动端远程控制」分区查看或修改
     * → v497 系统状态逐指标过期与多窗合并订阅（statusbar-system-status.md（git 历史） 新 9 条契约）：采样器每项指标携带 sampledAt，渲染端按 max(3×周期, 20 秒) 逐指标过期标灰且不参与综合预警，同时间戳重复渲染幂等短路、阈值签名变化重置防抖、disk 按项目路径分键；主进程按窗合并指标需求（OR）与间隔（min）单例采样，项目路径集合按窗申报合并（单窗/合并 32 条上限、入口校验绝对路径 ≤4096 无控制字符、退订先于校验摘账），磁盘采样返回路径→挂载点映射，各分栏只认自己路径的项目卷（未定位显示「定位中」、首帧未起采同样定位中，失败回退系统卷或不可用，绝不冒用其他项目的卷与预警），stat 探测与 statfs 同款在途复用+超时黑名单，win32 前缀匹配大小写/分隔符归一
     * → v498 F-01 性能止血与包体瘦身、额度分级熔断、Zero-Patch 纯原生降级（issue #518；specs/perf-lag-reduction.md 规则 21–30、specs/quota-tier-circuit-breaker.md、zero-patch-mode.md（git 历史））：①渲染端可见性门控 createVisibleInterval/onVisibilityResume（隐藏期任务回调为 0，切回按 0/50/150/300ms 错峰恢复）接入 heavy、实例协调器、回退扫描、subRate、药丸过渡与轮播定时器，track rAF 隐藏即停；②消息流观察器（off/fallback/observer 三态）取代 500ms 全文档扫描，hcObserver 收窄为 body 直属子节点，非药丸不挂 pillObserver，诊断仅在 config.diag 开启时同步；③桥心跳自适应（变化期 100ms、静止 1000ms、隐藏暂停）；④推送去重 speed_history_rev/all_projects_rev 配合 {_ref:"unchanged"} 缓存复用、缺缓存回发 need-full-snapshot；主进程轮询聚焦 1s/失焦 5s/隐藏暂停，热换与心跳隐藏暂停，DB 监听按 300/800/1500ms 退避；中继关态零定时器，系统状态隐藏采样不小于 30s、macOS swap 60s 缓存；⑤额度适配器 tier 分级（verified/experimental；minimax/kimi/commandcode/qianwen/ollama 默认关，不覆盖显式开关）与单源熔断（连续 3 次 network_error/parse_error 按 15 分/1 时/6 时退避，成功、手动刷新、更换凭据即闭合）；设置页额度列表四档排序（勾选且活动、仅活动、勾选未活动、其余）与展示期间冻结行序、实验性徽标、熔断提示与立即重试；⑥Zero-Patch：无法注入时扩展、CLI、MCP、doctor 独立可用，扩展开页请求轮询 10s，按插件版本一次提示，doctor 输出运行模式；⑦轮播仅留默认双语包 coding（其余 15 包导出 docs/rotator-packs/extra-packs.json），关闭态零挂载（实例协调器保留）；⑧设置页油猴脚本链接改指 Release 资产；熔断态的「立即重试」不受开关状态禁用（规格对源码核对时修正）
     * → v499 含引用草稿可增强：占位符通道与结构化回写（prompt-enhance.md（git 历史）「含引用草稿」条）：快照里的 prompt-mention 引用按文档序换成 ⟦n:显示文字⟧ 发给模型（路径、URI、插件身份不外发），回包校验（编号 1..N 不丢不改号、无游离括号、句首斜杠命令引用仍在句首；重复出现的引用降为纯文字）不过即不写回并提示「引用未被完整保留」；通过则原序列化引用对象逐字节回填重建状态，经宿主 setEditorStateJson 写回（不再走会降级 chip 的 setText），读回按换回 markdown 比对后才记历史；未登记节点形态、自带括号的草稿与缺序列化能力的桥维持原拒绝；系统提示词第 8 条约束占位符保留，命令类占位符用 markdown 形式
     * → v500 资源监控与性能优化中心：系统 / Electron / 插件三范围 11 项指标、顶部 A/B/C 三皮肤组件、六 Tab Tooltip、五分类设置；主进程 sysmon-client.cjs 改由 src/sysmon/ 分片拼接并升级 V2 分组调度（V1 信封不变、v2 成员按窗协商下发），渲染端新增 05-perf-* 与 05-resmon-* 进程级分片；默认仅观测、宿主补丁与实验默认关、持久日志默认关、资源中心总开关（cfg.enabled）默认开（2026-11-30 用户决定）且与状态条「系统状态」格的开关分开、两套可并行显示（没有「展示位置」，顶栏只挂标题栏）；只读观测器与 Patch Registry 移植自 ck-ys/zcode-lagfix（MIT，见 THIRD_PARTY_NOTICES.md），插件自有订阅对通知合并直通、与既有成本预算合成统一下限；Windows 外部探针可手动取消（resmon-probe-cancel）、顶部入口的隐藏原因在设置可见、补页观测按「更小的行 id 进入渲染区且视口锚行下移」判定并记录包装调用、观测与补丁的模块同步多一个 600ms 对账拍触发点（关总开关后没有帧也停用）；Tooltip 用户动作触发的重建不受焦点约束（鼠标点页签会让按钮拿焦点，原先连自己触发的重建也被拦住）；启动链回 localStorage 重读原文再升级 V2（此前每次注入 V2 键都回默认、总开关被打回关），状态条「系统状态」设置卡的写路径改走 V2 归一化（改阈值不再把总开关写丢、拆顶栏），面板重建的通用复选框回填不再碰资源中心分区；顶栏可用宽度去掉 demo 的 620px 上限（有空间就不折叠，标题预留 200 与边距 28 照旧）；「ZCode 应用」范围改为整棵进程树（CPU / 内存 / 进程表逐 pid 差分，新进程不计当拍、进程集合变化不整拍重置基线），macOS 新增按进程的网络（nettop，独立组 pnet 10 秒）/ 磁盘 I/O（内嵌 Python ctypes 调 proc_pid_rusage，物理读写）/ GPU（ioreg 每进程累计 GPU 时间，按全部进程摊设备利用率），配置键 procNetIntervalMs、rc 块 intervals.pnet；「恢复默认设置」只重置资源中心自己的 V2 配置，总开关与状态条「系统状态」格共用的旧键（格式、双间隔、卷开关、警告色、六个资源阈值、CPU / 内存 / 存储显示开关）沿用当前值（2026-11-30，此前整份默认对象直接写入会把总开关关掉并把状态条那一格一并打回默认；补丁快照随还原清空——离开自定义时调用方显式带了快照就以它为准，「一键还原」与「恢复默认」的全关快照此前被「离开即存快照」盖掉；审查收口：观测链与 5 秒采集拍按规则 21 做隐藏门控、rAF 排帧收口成单链、外观句柄 master() 不传参只读、宿主用量库路径改由主桥的同源解析传入）
     * → v501 资源中心 Tooltip 图标尺寸兜底（用户实报「插件」页拼图图标撑满半屏）：.zu-rc-tip 作用域内补 .zu-rc-ico（14px）与 .zu-rc-rowic（flex 行内布局、min-width:0）基础规则——此前两类的尺寸只在 .zu-rc-compare 表格内定义，「插件」页头部（.zu-rc-kv）与「重试」按钮（.zu-rc-rb）的图标无规则命中，zuRcIcon 的 SVG 只有 viewBox 没有宽高、按替换元素默认尺寸撑满整行；「插件」页名称行加省略号（min-width:0 + ellipsis），窄宽不再挤压右侧「共享进程」徽标
     * → v502 全栈性能优化（资源中心空载治理 + 大库冷启动 + WorkBuddy 读盘 + 逐问统计 + 快照复用）：资源中心默认订阅只报顶栏展示范围（Tooltip 与设置页打开恢复全部启用范围，net 默认周期 5s、下限 2000 保留），观测器 rAF 空载退避与双 Float64Array 帧环，帧体积门估算先行，顶栏写值不再同步回流、锚点观察器不吃自身写入，空闲跳过补页扫描；Tooltip 详情面按 Tab 懒订阅；macOS diskIo 应用范围改常驻 libproc 助手（退订 / 销毁 / 热换即收，异常退出回退单次并退避，子进程与流均挂 error 监听）；主进程 lagfix 检测与磁盘卷解析零同步 FS（冷文件，需完全重启）；zusage 速度日历流式消费 + 本地日边界表（10 万行首建约 1.46 秒降至 0.94 秒、峰值内存 93.9MB 降至 7.0MB）、增量探针三标量子查询合一、项目轻量行与详细行共用一次聚合、sub.list 逐任务费用分片批取；WorkBuddy 解析缓存改 LRU 有界 + 轻量摘要缓存 + 目录清单哨兵（600 文件热帧零读盘）、wb-overlay 稳定拍轻量探针；token_rate 会话累计单趟化（2 万请求峰值内存 14.7MB 降至 1.4KB）；speed_days 渲染端内容归一并纳入规则 27 推送去重（稳态帧约 108KB 降至 36KB）；overlay_install 同步规划目标读取减半。Windows CIM 同拍合批经真实定时器探针评估后不做，维持各查询独立 spawn。
     * → v503 剩余性能项收口（specs/perf-lag-reduction.md 规则 32、perf-patches.md（git 历史） T1 采样）：①额度选择观察器精确预过滤：观察范围不变，回调只对可能改变读数的变更读选择（属性只认 pane 自身与标记节点，增删只认「元素是标记本体或其子树含标记」，元素增删未命中时再确认输入框仍归属本 pane，空记录列表保守读），命中后仍同步对账，变更判定由两次 JSON.stringify 改为三字段比较；合成基准 500 条流式记录的整棵子树扫描由 500 次降到 0 次，无头 Chrome 6 万元素子树 500 次回调由 125.1ms 降到 0.5ms，真机 27 分钟 7882 次回调里相关的不足 236 次（主窗格 859 元素，读取合计约 29ms，体感在噪声内、收益随会话子树放大）；②T1 定时器探针的调度栈按回调函数采样：短定时同一 handler 首次必抓、之后每 10 次复采一次，其余复用已抓的结构化栈（自任务判定与调用点归因不丢），1000 次同 handler 短定时的抓栈由 1000 次降到 100 次、包装开销由 1.22µs 降到 0.22µs，长定时与 WeakMap 不可用的沙箱行为不变；③其余候选（签名整数版本号、热轮询异步化与周期放宽、请求轮询退避、Linux procfs 异步读、overlay.js 剥注释瘦身）实测在噪声内或违反测试锚点准绳，不做，证据记在规格「未做」。只动热文件 overlay.js，无需重启客户端。
     * → v504 ⚙「通用」新增「显示上下文洞察入口」开关（issue #541 后续）：真值在 config.json 的 insights_entry_enabled，经主桥 insights-entry 动作写入并随插件状态推送 insightsEntryEnabled；扩展进程监听配置变化即时重打左侧导航条目的可见性，无需重启；旧主进程未推该字段时勾选框置灰并提示重启，远控页面不渲染此行
     * → v505 资源中心「均衡」预设按 ZCode 版本的验收记录放开：主进程 pushPluginState 随插件状态下发宿主版本 hostVersion，宿主补丁验收表的键只认 ZCode 版本（不再回退插件运行版本，旧主进程缺键按未登记处理）；zuPatchBalancedSet 每次现读宿主版本，不再依赖验收门刷新的缓存；新增 zuPatchBalancedAvailable，设置页「均衡」卡片在当前 ZCode 版本有已验收常规项时可选、否则禁用并在卡面写明「当前 ZCode 版本未验收」，ZCode 升级到未登记版本自动回到禁用；已在位的包装类补丁每次同步同样过验收门（此前复用分支先于验收门返回，经开发旁路装上的补丁在旁路撤除后仍是已生效、包装不卸）；ZCode 4.0.0 登记 throttle、adaptive、switchGuard、hidden、paneSwitch、paneHold、refocus（mask 在该版本的时间线上没有可关的遮罩，空操作，不纳入）
     * → v507 「重启 ZCode」在安装进程仍存活时不再放行（issue #548）：更新器状态新增 installActive（读取时现探待同步意图里记录的安装进程是否存活，意图自安装尝试开始起满 15 分钟即不再采信——pid 被无关进程复用或孤儿安装挂死时不得让按钮永久禁用）；此前更新恢复阶段（上一个更新器实例留下的安装进程仍存活）面板显示「正在安装」而 busy 已被 check() 收尾清零，浮层按钮与主进程两道门都只看 busy；现在两道门同时看 installActive，主进程在真正退出前再核验一次（受理后定时 tick 刚开新一轮更新时中止退出，渲染端由 90s 仍存活兜底还原按钮）；主进程部分是冷文件，需完全退出 ZCode 后重启生效
     * → v508 套餐额度可切换右上浮窗、拖动位置、选择剩余进度样式与指定额度来源。
     * → v509 UI 设计系统底座：新增 00-ui-a-tokens-and-icons 分片——语义 Token 注册表 ZU_TOKENS（--zu-ui-* 七族，颜色 29 项映射宿主 --color-* 并带深色回退）、插件自有根清单 ZU_UI_ROOTS、每 document 每代一份的 Token 样式表 zuUiEnsureStyle（00 启动自清清旧代，实例创建时幂等重建）、图标工厂 ZU_ICONS / zuIcon（资源中心 ZU_RC_ICONS 收敛为别名视图，渲染逐字节不变）与七级层级 Token（只命名不调值）；代表消费者迁移：资源顶栏 7 处与 rotator 悬停气泡 5 处颜色声明改读 Token（外层 Token、内层保留原宿主变量与回退，Token 缺席期行为不变）；静态棘轮 scripts/check_ui_consistency.py 与基线 scripts/ui_consistency_baseline.json 接入 check_all
     * → v510 issue #549 项目自定义图标：本地项目可选 Emoji 或内置 Lucide（静态登记库，picker 双 Tab+搜索+恢复默认），侧栏行、编辑项目弹窗按钮、Composer 项目菜单与原生项目管理行共用运行目录 project-icons.json 单一真值；身份=(data-project-host, data-project-id) 复合键且仅 host==="local"；主进程新增 project-icons-read/-set/-reset/-enable 受限动作（entry.rev 条件写防 ABA、锁文件互斥、损坏/未来 schema fail-closed、成功后 __zusageProjectIcons 广播）；旧主进程未知动作回 unknown action，渲染端据此整功能降级并提示重启；未配置/关闭零周期任务（renderer 轻对账拍仅「支持+开启+有配置」时运行）；主进程部分是冷文件，需完全退出 ZCode 后重启生效
     * → v511 统计查询失败可见与额度隔离（issue #547）：主进程查询失败（常驻进程回 error 或无响应）时向各窗口推一帧带 stats_error 的通告，数据部分沿用上一次成功快照（没有则是空壳），同一条失败不重推、成功快照到达即覆盖；此前查询失败完全静默，状态条停在初始全 0、与「正常但还没有数据」无法区分；handlePayload 里额度三步包进隔离，额度模块抛错只丢本帧 quota 字段，不再连带阻断统计推送；浮层在置顶系统徽标位渲染「用量查询失败」徽标（纯文本悬停说明带失败原因，帧不带该字段即消失；精简主题与移动模式不显示），格面数值不动；有意停掉常驻进程（热更重启 / 升级 / 退出）时在途请求的作废结算不通告、查询超时仍通告；成功帧无条件成为补推基线，重开窗口不重放旧失败通告；主进程部分是冷文件，需完全退出 ZCode 后重启生效
     * → v512 任务侧栏「后台运行中」动态标识：任务本体已停（会话阶段不是 running / prewarming，行首不转圈）但后台仍有工作在跑（后台 Bash / 子代理 / 工作流）时，在任务标题文字左侧挂一枚绿色旋转环；判定直接读宿主任务对象上的 __zcodeSessionActivity.hasBackgroundWork（引擎侧 = backgroundWorks 里任一条 status 为 running），与宿主「活跃中」分组同一口径、覆盖侧栏全部会话；新增 05-task-background-running 分片（顶层零副作用、随首个实例创建幂等启动；fiber 上溯取任务对象、按标题归属记录插入、挤位挪回与孤儿摘除、标识与样式表按代际归属、自续约 1200ms 对账（隐藏窗口只续约不干活，不占补拍登记表、不与心跳慢档同值）），图标注册表加 loaderCircle，.zu-tbr 登记进 Token 根清单；本体运行中不叠加，取不到任务对象 fail-closed 不显示，移动远控模式不启动；纯渲染端热文件，无需重启客户端
     * → v513 UI 设计系统 Phase 2：新增 00-ui-b-primitives 分片（行式 tooltip 行 zuRtRow、行式 CSS zuRtCss、额度分段 zuQuotaSegHtml；迁移 quotaTipHTML 与 subRowTipHTML 的行式外壳及 quotaCandidates.segHtml，输出逐字节不变）与 00-ui-c-formatters 分片（格式化纯函数层 zuNumTrim2、zuNumScale、zuNumScaleRounded、zuMoney、zuEsc、zuStampValid、zuPctOf；桌面 cnUnit、unit2、fmtMoney、汇率气泡 money、fmtStartS 改为薄 wrapper）；速度 V3 图表与资源中心 tooltip 的轴线、网格、标签、图例等非业务样式改读 Token；跨端 Token 小适配器（扩展两页别名映射、WorkBuddy 深色常量并升 PAGE_VERSION）与契约测试、各端格式化黄金样本；静态棘轮规则升 v2（Token 声明值精确豁免，被豁免命中不再误判为重命名）；规格新增浮层归属与状态契约、数字格式化契约
     * → v514 套餐额度消耗明细：原生「上下文容量」浮层「剩余额度」两格进度条下方加一行「工具调用明细 / MCP 明细」入口（真机每格仅 88 至 93 像素，放不进标签行；两格识别作挂载闸：MCP 格认宿主 data-context-mcp-usage、工具调用格认五语言标签加结构，认不出即不挂），打开共用弹框（文档级单例 .zu-qd-dlg，父浮层关闭不影响）：工具调用=额度概览 / 调用记录 / 会话分析 / 数据对照，ZCode MCP=额度概览 / 调用记录 / 会话分析 / 额度历史。三个账本互相独立、数字不相加：工具额度只认 quota/limit 的 TIME_LIMIT(unit 5, number 1) 且已用加剩余等于总量时才认总量；官方 MCP 日额度取 zcode.z.ai /api/v1/mcp/usage 的 total_usage（按需 5 分钟 TTL，身份头与宿主同构、两把令牌走既有解密入口；芯片立即刷新顺带一次，开快照记录后随套餐源结算采集，不新建轮询）；本机记录由 zusage.py tool-usage 子命令只读查询 tool_usage（mode=ro 加 query_only，分类注册表精确名单，父子会话合并守恒，running 不进终态合计），主桥冷文件 quota-detail- 前缀转发并在该处起一次性 Python（额度客户端受结构锁不得带子进程）；服务端历史走 credit-usage/usage-detail（缺失保留 null、不补 0）；数据对照只并排不算差值；快照只写运行目录 quota-mcp-snapshots.json 且按账号隔离；账号代际 epoch 丢弃迟到结果。⚙ 新增「套餐额度详情」分区（入口 / 本机统计 / 对照 / 快照记录 / 保留天数 / 默认范围）。冷文件改动需完全重启 ZCode 后入口才出现；图标经统一图标工厂 zuIcon（注册表新增 blocks），弹框层级与阴影引用设计 Token，分类色与遮罩按静态棘轮 exceptions 精确豁免
     * → v515 任务侧栏「后台运行中」标识改挂行首状态槽（用户实看后规格：位置要与默认 loading 保持一致）：标识挂进行首图标位容器里宿主的 span[aria-hidden] 末尾并绝对定位铺满（16px，同宿主 size-4），位置、尺寸、显隐与宿主运行中转圈同源（槽的 hidden / invisible 随宿主走，React 对其条件子元素的增删不碰手动节点）；行首显示错误点或未读点时不叠加；取不到行首槽（如分组拖拽行）不显示；标题前不再插任何节点
     * → v516 UI 设计系统 Phase 3：桌面分片的宿主颜色引用全量经语义 Token——脚本批量包装 973 处（连同此前 67 处共 1040 处、20 个分片），形态 var(--zu-ui-c-<T>,var(--color-<host>,原回退))，内层原文逐字节保留、取值不变；注释与台账示例、宿主变量名对不上 Token 的引用（135 处 19 个变量）不包装。颜色 Token 声明改为只透传宿主变量（var(host)、不带注册表回退）：读不到宿主变量的文档里 Token 失效、包装回落到各处原回退，移动远控页渲染与迁移前逐像素相同（带注册表回退时 1040 处内层回退无一相同，会把强调色由蓝变白、inherit 变固定色、透明输入框变深色填充）。新增规则锁 tests/overlay-ui-token-wraps.test.cjs（Token 与宿主变量一一对应、每处包装内层 host 一致、无双重包装、可映射候选清零、不可映射宿主变量回退位内不包装、包装可机械识别、无裸读、157 对内层写法快照、Token 只透传）；既有按源码原文断言的用例经 unwrapTokens 规范化后按原文匹配。设置 / 弹框 / Tab 外壳的结构性统一列剩余债务。纯渲染端改动，热重载即生效。
     * → v517 浅色主题与 Windows 巡检修复（Windows 每日巡检 2026-12-01 真机实测，三处渲染端）：① 重置卡徽标——徽标 2026-10-28 迁出上下文按钮、挂到工具行后，浅色规则 [data-zusage-light] .zu-ctxrst.* 只认祖先标记，在真机上永不命中，浅色主题下徽标一直是深色三色（#3ecf8e 对浅色表面 2.0:1，其余 chip 同档为 3.47:1）；syncResetBadge 随 bar 主题给徽标自带 data-zusage-light（同额度 / Git / 系统状态 chip 的 syncCtxLite），浅色规则并认徽标自带标记，深色取值与挂载位置不变，既有用例只按源码串断言浅色规则存在，补行为用例（标记随主题打上 / 摘掉）。② 资源中心报告类视图 .zu-rc-repv 与项目图标 picker 的次要文字——写的 --color-fg / --color-fg-subtle / --color-muted-foreground 在宿主 4.0.0 里并不存在，深色回退值在浅色主题下原样生效（近白字压浅底 / 灰字约 2.5:1）；9 处改经语义 Token var(--zu-ui-c-text|c-text-subtle,var(--color-foreground[-subtle],原回退))，随宿主主题翻转，Token 样式表缺席时回落原值度明细弹框容器 ≤519px 时 Tab 行横向滚动的 .zu-qd-tabs 补 scrollbar-width:thin（Windows 经典滚动条会在 Tab 行下多出约 17px 横条，macOS 覆盖式滚动条不可见）。热重载即生效。
     * → v519 套餐额度消耗明细真实数据修复（quota-usage-details-evidence.md（git 历史） R22）：主进程本机查询由「同窗只许一条在途、新来顶掉旧的」改为每窗最多 6 条并发、超限终止最早的一条并回 busy——原逻辑让同一页面并发的汇总查询永远不回包，概览的本机分类与会话分析的两个 KPI 显示为空；弹框关闭时入口已随父浮层卸载的，焦点退到宿主上下文按钮；搜索词恰好是分类名或 id 时按该分类筛选（列表工具列显示的是分类名，原先只能搜工具原名）；浮层热重载后两个入口与 ⚙「套餐额度详情」分区会消失到主进程下一次推状态（开机初值漏了从缓存恢复能力标记，逐字节相同的推送又被短路），开机改认缓存。冷文件改动需完全退出 ZCode 后重启生效
     * → v520 ⚙ 更新日志「展开全部/收起」按钮只在确实有隐藏内容时显示（issue #573）：折叠预览按整节切分、短日志（如 v1.5.28 两节约 750 字）折叠渲染已含全部正文（more=false）且展开/收起两态 HTML 相同，旧显示条件只看「日志已加载」，按钮可见但点击只在文案间翻转、内容不变——报告的「按钮无效」；改为折叠渲染 more=false 且未处于展开态时按钮隐藏，与「还有更多内容」提示行同条件；判定不得用当前态渲染（展开态恒 more=false，会误藏「收起」入口，R2 审查抓回）。热重载即生效
     * → v521 提示词增强可携带当前会话近期上下文（issue #553「会话上下文」）：显式开启且按实际增强目的地授权后才读取本分栏当前会话最近 N 轮已完成的用户/助手正式正文，经三协议同一 builder 发给增强模型；桥零改动（v3 只读访问器加点击时一次有界读取），主进程按固定码校验载荷并在每条网络腿前复核授权，失败回执不带上游正文，设置页测试恒仅草稿。
     * → v522 任务侧栏「后台运行中」标识去 spinner 化（issue #578）：v515 把标识挂到与宿主 loading 同槽同尺寸后，宿主同款旋转环与宿主加载转圈（同位置、同 16px、同旋转动画，只有颜色不同）无法区分，报告者会话内托管 dev server 期间把常驻显示的绿色旋转环误读为「项目列表会话项一直转圈等待」，回滚 1.5.26 后消失；形态改 8px 绿色实心圆点 + 1.2s 呼吸脉冲（prefers-reduced-motion 静止），位置、点亮条件、归属记录与对账节奏全部不变，图标注册表的 loaderCircle 随唯一消费者退役一并摘除。热重载即生效
     * → v523 ⚙ 通用新增「后台运行中标识」显示开关（issue #587）：zusage3.taskBgBadge 缺省开、仅显式 "0" 关闭；关闭时插件完全不注入标识、行首恢复宿主原生内容（宿主本就不为「本体已停 + 后台有工作」渲染自己的转圈，不伪造插件转圈）；对账拍与样式表保留，下一次对账即摘除/补上；纯渲染端偏好，热重载即生效
     *   （同批）借鉴 obsidian-prism 的信息架构：⚙「关于数据」分区末尾增加上游致谢链接行（LINUX DO / Lucide / zcode-lagfix / obsidian-prism，走 openExternal 桥），「插件更新」区补热加载生效说明（普通模块自动热重载无需刷新，注入壳等冷文件需完全退出 ZCode 再打开）；只借鉴展示形式与措辞、独立实现，详见 THIRD_PARTY_NOTICES.md
     * → v524 状态轮播扩展词包「默认远程下载 + ⚙ 手动导入」（用户决策）：规则 30 瘦身后退役的 15 包与瘦身前完整版 coding（归档 id coding-full）不再回 bundle，改为渲染端匿名 GET 仓库公开归档 JSON（GitCode 镜像 raw API 主源、jsDelivr 与 GitHub raw 兜底；7 天 TTL 惰性查新、零定时器、失败静默留旧缓存）或 ⚙「导入词包 JSON」装载；逐包严格校验（单条不合法整包拒收、撞内置 id 丢弃、单包 ≤4000 条、集合 ≤64 包），登记进 PACK_BY_ID/META 尾段（ext 标记）后与内置包同权——勾选清洗、knownPackIds 一次性补开、词池合并、查看弹框全走既有路径；面板词包清单尾部加状态行（载入数与来源）与导入按钮（文件选择，change 委托转发，接受归档格式或裸数组）；window 粘性缓存跨热重载复用、localStorage 跨会话持久；渲染端首条外链（此前零网络），真机 CSP 行为待验收，被拦即走导入兜底。热重载即生效
     * → v525 「显示昼夜像素摆件」说明单行不换行（用户要求）：该行说明含 11 款摆件枚举约 75 字，在设置卡内折成约三行；按用户在「单行截断+悬停全文 / 精简文案 / 字面 nowrap」三案中拍板的字面 nowrap 实现——`.zu-settings label:has(> .zu-mascot-habitat-enable) em{white-space:nowrap}` 只命中该行，不截断、不加省略号；窄面板下超出部分被 .zu-settings-card 的 overflow:hidden 裁掉、延伸段与 order:2 开关重叠属该取舍的既知可见后果
     * → v526 像素伙伴设置卡贴边圆角修复（用户截图圈点）：花名册/预设/姿态网格与预览舞台距卡片边框仅 1px 全贴边，首尾按钮的边线在卡片 12px 圆角处被 overflow:hidden 沿曲线裁断，角上呈直角缺角观感——四个网格补内距（roster `12px 12px 0`、presets `0 12px`、pose `0 12px 12px`、舞台 margin 改 `0 12px 10px`），与其它分区卡 12~14px 内距约定一致
     * → v527 像素伙伴默认阵容改双宠经典（用户要求）：state 缺省 mascotMode `quad_crabs`→`duo`、mascotRoster 缺省同步 `{c:1,k:1,d:0,w:0,m:0}`（00 恢复分支本就按 mode 播种花名册，无存储用户自动落 duo）；05 运行时两处缺省/非法值回退与 00 lsSet 回退同改 duo；设置卡首帧 HTML——duo 预设按钮 aria-pressed 置真、白龙/蓝鲸/迷你小蟹角卡片改「休息中」。已存储过阵容/模式的用户不受影响（存储值优先），显式关掉的摆件开关不动
     * → v528 撤销 v525 摆件说明单行规则（用户改令恢复自动换行）：字面 nowrap 在真实卡片里把说明尾部裁掉、延伸段压过右侧开关，观感不可接受；删除 `.zu-settings label:has(> .zu-mascot-habitat-enable) em{white-space:nowrap}` 整条，说明回归 `.zu-settings label em` 基线的自动换行与 72ch 折行帽，其余设置行不受影响
     * → v529 摆件说明宽度放开到 100%（用户要求）：`.zu-settings label em` 的 `max-width:72ch` 把约 75 字的枚举文案帽在约 544px 内折行；补作用域规则 `label:has(> .zu-mascot-habitat-enable) em{max-width:100%}` 抬帽，说明跟随所在 span 整行宽自动换行，其余设置行仍保持 72ch
     * → v530 像素伙伴默认阵容改「全员休息」（并行会话重构收口）：00 缺省 mascotEnabled 1→0、mascotMode "duo"→"off"、mascotRoster 缺省全关，恢复分支种子逻辑与设置卡首帧（五张花名册卡与四个预设按钮全「休息中」）同步；已存储过阵容/模式的用户存储值优先不受影响，v527 的双宠经典缺省被本代替换；昼夜摆件缺省仍开
     * → v531 Windows 每日巡检 R3：像素伙伙「全员休息」后关面板残留样式表（zuMascotStopPreview 归还）、隐藏时停拍（zuMascotArm 不续约 + onVisibilityResume 补拍）、建议下一条提示词在运行态 / Enter 发送后不再吞 Escape（宿主停止键）、幽灵文本行高 inherit；inject-main：移动中继开关的 updateConfig 改走 pythonArgv()。
     * → v532 像素伙伙预览建舞台失败时清理已建 actor（window 指针监听与节点）；规格验收 4 与台账补记「预览失败只归还本次借来的样式表、异常原样上抛」（R3 独立补审收口）。
     * → v533 统计卡视觉层级（Issue #574 P1；只改视觉，字段/口径/门控/交互不变）：四卡行容器追加语义组类（zu-krow-scale/timing/efficiency，行一 zu-krow-total 既有），新增 statGroupCore(variant) 仅四卡注入（tools 变体样式串不变、statResponsiveCore 一字节不动）——次级两行去底色改语义细线加留白，核心区/效率区保留轻背景；字号阶梯按组分化（总量 +9/+5/+3、输入输出 +5/+3/+1、次级 +2/0/-2、效率区沿用 +6/+3/+1、标签 -2、副行与页脚 -3、表头 -2，长值分桶组内恒 普通≥长1≥长2）；缓存命中率浅色修正——原硬编码亮绿在浅色 tooltip 上对比仅约 1.4:1，浅色改为只消费已登记 Token 的派生色（成功色 49% 混主文字色的 color-mix，宿主变量在/不在两种环境实测均不低于 4.5:1），深色规则不动；明细表去 32px 行高帽、行悬停语义底、full 档首列改表宽百分比（模型表 32%、项目卡两表 35%）；今日卡「输入」标签补 .zu-kpi-label 外壳与其它三卡同型。契约测试 tests/overlay-stat-visual-hierarchy.test.cjs
     * → v534 统计卡差异化 KPI 与轻量分析（Issue #574 P2；统计公式与快照既有键不变，Python 侧只附加 tier、tools_source、providers 三个元数据键）：规模行按范围差异化——本轮卡=请求次数 / 本轮模型数 / 工具调用、累计卡=请求次数 / 对话轮数 / 模型数、今日卡第三格改「活跃会话」，v302 的跨范围值（所属会话轮数、所属项目会话数）下沉为规模行下方的范围说明行（有值才显示）；缺键 / 空数组 / 回退帧一律显 — 不伪造 0；耗时行改名「平均首字延迟 / 累计请求耗时」（后者标签带口径 title），工具注记不再依赖模型明细块存在；输入 / 输出构成条（cache_read 比 input、reasoning 比 output，四条门控同时成立才画）与模型表 Token 占比条（分母恒为卡总量）；明细表表头排序——Token / 请求 / 均速 / 费用列可点、aria-sort、原始精度、稳定次键、缺失置末、全量先排序再切片、截断注明排序范围、按实例 × 数据源 × 范围键隔离并随归属键复位，排序结果按数组引用缓存（同一帧重复渲染零重排），tip 根上三条委托监听随实例创建与回收；费用气泡补三行（估算非账单 / 匹配层级 / 多供应商）。契约测试 tests/overlay-stat-kpi-differentiation.test.cjs、tests/overlay-stat-sort.test.cjs
     * → v535 统计详情中心与历史分析（Issue #574 P3 / P4、usage-detail-query.md、usage-detail-history.md、usage-detail-export-density.md）：四卡标题行「详情」入口（远端 pane 禁用态、移动端不渲染）打开文档级单例弹框 .zu-ud-dlg（七页签：总览 / 请求 / 模型 / 会话 / 项目 / 趋势 / 费用，按真实支持能力启用；六态只按后端 status 分；会话令牌 seq 拒旧、每窗至多 2 条活动查询、关闭零查询；旧主进程显需完全重启、远端会话显不支持），数据经冷文件 inject-main.cjs 的 usage-detail 薄分支（键白名单、view 与后缀相等、远端拒、载荷 4KB 按字节、并发 2、20s kill、回执 4MB；含冷文件改动需完全重启一次）转发到 zusage.py usage-detail 一次性只读子进程（九视图、半开区间、keyset 钉窗游标、每页 SQL 条数固定、参数化 SQL）；总览「计算分布」按需取 TTFT / 耗时 / 速度的 nearest-rank P50 / P95（门控 5 / 20），费用页签三档牌价覆盖与每轮平均费，页脚 CSV / JSON 导出（5000 行上限、公式注入防御、费用关剥费用列、零新 IPC）；唯一的显示密度设置 zusage3.density（紧凑 / 标准 / 详细，缺省标准，只改拼哪些行与明细切片数，详细档「趋势 · 分布」直跳链接、卡内零查询）；同批收口：今日卡最窄档注记行间距收紧消除新增内滚、耗时行英文标签改缩写（Avg TTFT / Total req. time）。契约测试 overlay-usage-detail-{core,dialog,export}、usage-detail-e2e、inject-usage-detail、overlay-stat-detail-entry、overlay-stat-density
     * → v536 账号管家首入（默认关闭）：顶栏账号胶囊 + 轻面板三视图（列表 / 详情 / 查询凭据）与 ⚙ 设置面板数据与统计分组下的「账号管家」分区——把每个登录过的 ZCode 账号存成本地快照、确认退出后一键切换并重启、各账号套餐额度一屏对比；主进程新增 account-core / account-quota 两个冷模块（快照事务带待决记录与启动期对账、Windows 数据目录只设一次可继承 ACL、加载期零文件读取），额度归一化与 quota-client 同口径；渲染端文案全部双语、上游字段转义，默认关闭零节点、零定时器、零请求；显示名昵称优先（手机号登录的邮箱不当显示名），订阅价格按元显示实付价与续费价。
     * → v537 子代理 store 通知仍逐条 ingest 并同步更新槽位速率；只将重复的 pane 展示投影合并到每实例一条 rAF，主会话推送仍同步且会消费待刷帧，dispose / bridge detach 取消旧帧（specs/perf-lag-reduction.md 规则 33）
     * → v538 像素伙伴新增 GLM 小智、代码星光及五宠预设；右键直达设置，标题右侧提供互动指南。状态按钮出现时分区落地，跨边缘巡逻自动跳跃，保留拖拽抛掷和叠塔。
     * → v539 像素伙伴随任务阶段切换姿态，长时间思考和执行任务时走动或跳跃；排队消息出现时按队列与状态按钮分区落地。
     * → v540 生成速度准确度与校准加固（2026-12-02 专项审计闭环）：① 实时估速校准迁至真正模块级有界内存 LRU（MAX=64，不落盘），主会话与子代理补齐 8 项防污染门控（observedLive / completedSuccess / 非压缩 / 仅拒未回填驱逐 / 轮次去重 / ≥40 token 且 ≥40 字符 / 0.6–8.0 离群拒收 / 1.0–6.0 钳制 + 0.35 EMA），权威模型身份取自本轮实时选择（禁读滞后 lastView），子代理不再无条件继承父模型 c2t；② turn-stats 保持窗累计续期封顶 4500ms，展示协调器与子代理相对计时加时钟回拨防护；③ 估算态三主题挂零占宽 .zu-est（轻透明度呼吸，reduced-motion 下点状下划线兼容 .zu-ultra，不破坏 6.6em 与十档色阶），V3 单轮提示加权均口径；④ Python 新增三态 query_first_token_cover_rules（保冻结签名、模型级负覆写 + 异构中转站 fail-closed）、_COVERS_CACHE 按水位隔离防跨库与 80s 陈旧、row_gen_ms 补有限数守卫并对齐场景 5（保留场景 4）、_last_valid_rate 与本轮速率过滤辅助源且豁免子代理子会话、V3 筛选在 capFlag=1 时不再泄漏被截断模型。
     * → v543 逐问统计行跟随 ⚙ 语言（issue #607）：回答末尾统计行的富文本（token_rate.py format_turn_line）与占位行（turn-stats.js format）两形态此前写死中文，英文模式下仍露出「首字 / 输出 / 生成 / 累计 / 预估费用」与中文日期。语言经 turn-text 请求的 lang 分量转达，inject-main.cjs 仅在 "en" 时给 Python 加 --lang en，Python 走英文分支（与浮层英文词典、rateTipHTML 说明卡同词：TTFT / Output / Gen / segs / Peak / Session avg / Session total / Est. cost，标记 token/s(this turn)，采样时刻 Dec 2, 2026 14:15:24 不读 locale，生成耗时 7m 44.8s / 1h 2m 4.8s）；占位行 format 新增第四参 lang，「(本轮)」标记英文为「(this turn)」；isRateLine 双语认标记（悬停说明卡与防叠双行对英文行等效）；说明卡「累计」的英文标签对齐为 Session total。缺省与其余取值逐字保持中文，数字格式仍只由 cn / forceKmb 决定；inject-main.cjs 为冷文件，未完全重启时富文本仍中文属预期中间态。代际说明：v541、v542 已被在途分支占用，本条顺延为 v543。
     * → v544 桌面与远控页共用状态条（PR #612，原 v541 顺延）：平台适配器隔离取数、分栏关注、实时速度和桌面专用功能，远控按同一连接同步六项显示偏好；审查收口修复 syncUpdate 早退、已有本地开关键重复落专属键与恢复支持解锁、广播门控及远控页残留桌面分区/重复 hidden 属性。规格见 statusbar-cross-platform-architecture.md（git 历史）。
     * → v545 模型选择器倍率徽标：版本未知默认改按 V2 历史套餐口径 + 配置钉代际。V2 Max 用户在订阅元数据缺失（BigModel 额度源未启用/订阅接口未回 version 字段）时曾被按 V3 积分口径显示高峰全 1.00×（V2 实为 5.4 2.00×、5.3 3.00×、Flash 0.60×、FlashX 3.00×），低估真实消耗会误导用卡——未知版本改默认 factors（标签中性「额度消耗倍率」、来源链接 usage-revision，宁可高估不低估），段内无 factors 的残缺段才防御性回退 factors_v3（真实历史段恒含 factors）；新增 config.json pricing.peak_plan_version（v2/v3，大小写不敏感，非法值归空=自动）经快照 peak.glm_plan.version_override 下发、优先于订阅元数据（team 由 providerId 判定不被覆盖）。token_pricing.peak_snapshot_segment 增可选 version_override 参（归一化后落段内同名字段），zusage 快照从 load_config 读取传入。
     * → v546 高峰横条右段改实时倒计时（model-peak-factor-badge.md（git 历史），v545 已由 PR #615 合入）：横条由「⚡ 当前为高峰期 · 高峰倍率生效中」改为单行「⚡ 当前为高峰期 + 倒计时胶囊 HH:MM:SS + 后进入错峰折扣」，旧右侧静态词永久移除。数据只消费快照 peak.glm_plan.next_change_at（epoch 秒）按绝对目标时刻重算（ceil 秒、上限 99:59:59），不递减计数、不新建峰谷时间表；到期仍是峰帧时显示「⚡ 时段更新中 / 等待更新」，不翻 is_peak、不改倍率、不发请求，等下一权威帧照原逻辑摘除或恢复；deadline 缺失/非法/毫秒误传降级为只留状态、隐藏右段（不渲染 NaN/负值）。复用分支同样走统一渲染并在同秒零写、仅秒变化时写同一数字节点；刷新继续复用 heavy 600ms 与 hcObserver，零新增 timer/observer/IPC/网络。样式新增胶囊与 em 容器查询窄宽降级（≤21em 换「后错峰」、≤17em 只留状态+时间，阈值按实测固有宽度定），横条高度不变；11 分片新增纯函数 zuPeakCountdown。
     * → v547 账号管家设置分区 v2 + 移动端远控身份桥（PR #617，paixx-gz；v546 已由 PR #616 合入）：⚙ 账号管家分区改行式语言（分组标题 + 两列行 + 预设卡组，样式对齐资源与性能中心，颜色/字号全走语义 Token）；新增「额度刷新方案」四预设（省流 10min/均衡 3min 默认/实时 1min/自定义，与间隔选择双向联动，间隔扩到 1-30 分钟七档）与「胶囊显示方案」三预设 + 四单项（状态点/账号名/套餐徽标/额度条 0-3 条，扁平键 ah_capsule_*，经 ahFrame.settings.capsule 下发，胶囊按偏好渲染，旧主进程无字段=全开向后兼容）；新增「移动端远程控制」分区（远控身份桥：手机登录所选快照账号即可远控本机，电脑任务仍走当前登录账号额度；patch_install.py 第三处主 bundle 定向补丁 getLogin 装配点 + account-remote.cjs 冷模块，未启用/不可用 fail-open 回官方，状态落 remote-control-state.json 仅作展示不含凭据；规格见 account-hub.md（git 历史） 与 asar-install.md（git 历史））。审查收口：writeState 节流改按内容比对（checkedAt 不再参与，节流失效修复）、快照重捕后失效桥缓存、zuAhRow 死引用清理、config.example.json 登记新键。
     * → v548 跨端功能门事后审查收口（跟进 PR #612，原 v545 顺延）：补齐全部 6 项专属关闭键功能（planQuota / pluginUpdates / promptEnhance / autoCompactThreshold / manageRelayPush / turnStatsLine）在恢复支持后的点击解锁闭环与解锁态无弹回同步；将 syncQuotaDetailPrefs 与 mobileBox 移出 syncUpdate 的 updatesEnabled 分支并修复 restartNotice 的 disabled 对称性；补全 zuStripHiddenPluginState（含 enhanceContext 与更新次要字段）及广播/请求门控（含 suggest / sysmon-refresh）防解锁后去重吞帧；收紧 panel click 委托（去 label 泛化绕过）与 input 委托并消除 promptEnhance 处的 mobileMode 硬编码；统一 05-resmon-* 的 systemStatus 门控并移除 09-account-hub-settings 远控不可达死代码。
     * → v550 统计详情弹框观感（Issue #574 真机验收回写，v549 已被在途 PR 占用；specs/usage-detail-center.md §8.3、usage-detail-history.md §1.4）：注记条分隔符由块级改行内（原先「·」独占一行）；表格数值 / 金额 / 时间单元格不折行、文本列与副行可折、每个表格包一层横向滚动容器（装不下时表内滚动，不撑破内容区）；费用页签「估价」分项各自整体不折行；趋势页签在后端不提供昨日对比的范围下不渲染「对比昨日」列（原先逐行写「昨日无数据」）；表格单元格内边距 8px→6px，费用页签供应商标识在首个「:」后放可断点（长标识不再把列撑宽）；时间范围新增「今天」预设，从「今日合计」卡进入默认选中（窗口 = 今日零点到明日零点，趋势自动按小时分桶并带昨日同期对比；其余范围默认仍为最近 7 天）；四卡标题行右侧范围胶囊里的「详情」图标与文字垂直居中（statGroupCore 规则，骨架字号行与工具卡样式串不变）
     * → v552 统计详情请求页签模型列的供应商标识截短（Issue #574 真机观察）：account:… 形态的长标识有近四十个字符，默认弹框宽度（760px）下模型列只有约 100px，副行折成三行把整行撑高；现超过 14 个字符截到 14 个加省略号，全文放进副行的 title（费用页签的供应商标识不截短，那里有列宽预算与可断点）
     * → v553 任务侧栏后台标识批量归属对账改用拍内 Set 身份集合，消除多行标识二次扫描（specs/perf-lag-reduction.md 规则 34）。
     * → v554 宠物素材库（specs/pet-library.md；原选 v549、v550，首版改 v552，三者先后被硬件传感器增强线与统计详情线占用——v551、v553 为在途 PR 预留——最终顺延至 v554：设置「像素伙伴」新增「我的宠物」卡与「添加宠物」弹窗——在线安装 Awesome Codex Pet / Petdex 两画廊的宠物或本地导入 ZIP（主进程受限下载，SHA-256 / 尺寸 / 真实解码逐项校验；仓库不含任何宠物素材，全部由用户本机导入），Codex 图集 V1 / V2 接入既有 actor 舞台（新增悬停打招呼、拖拽方向、V2 十六向环视、窗口内自由停放），库与配置落在 ~/.zcode/zusage-pets/；主进程新增热模块 pet-library.cjs（src/pet/ 分片），首次启用需完全重启 ZCode。
     * → v555 设置「像素伙伴」的「我的宠物」卡移至「全状态实时预览」卡之后（用户指定顺序；与主卡、预览卡同级，不再嵌在主卡内）。
     * → v556 「添加宠物」弹窗 Petdex 外链统一指向 petdex.dev/collections/franchise-pokemon（用户指定，不再按语言分文档页）。
     * → v557 可见宠物上限由 8 提升到 16
     * → v558 内置「智谱娘 · 小谱」素材包（字节内嵌于 pet-library.cjs，默认不启用）：服务创建时按内容指纹幂等落库、移除后不重播（builtin-state.json）；「我的宠物」卡对在库未启用的内置宠显示一键启用横幅（关闭存 localStorage）。素材无许可证文件，公开分发的授权决定由维护者作出并记录于 THIRD_PARTY_NOTICES.md。（用户指定；zuMascotCapCheck / ActiveList 截断 / store·service caps 同步）；「全状态实时预览」在原生阵容之后追加已启用第三方宠物（复用素材接线与逐帧渲染，姿态按钮按会话状态映射）；第三方宠物空闲自主巡逻（图集 1/2 行走动帧，随机方向与间歇，会话相位与交互优先，仅输入框舞台）。
     * → v559 硬件传感器增强（原 v543 顺延）（Fastfetch 可选组件）：新增 05-resmon-fastfetch 分片，在「资源监控」Tab 顶部原地渲染组件卡片（19 状态矩阵、原生确认框等待态、主进程推送 seq 去重、旧 loader 握手、真实下载进度与 committing 禁取消、aria-live 节流播报与焦点保持、窄屏 wrap 全走设计 Token）；系统 Tooltip 温度标签按 primaryKind 动态切换（GPU-only 绝不标 CPU）、增 ACPI/SMC/提权副注与逐设备明细、未安装轻量引导直达卡片且不触发下载；temperature:system 趋势 ring 按 source|primaryKind 签名切段；维护诊断报告增脱敏只读字段。
     * → v560 Windows 每日巡检修复（2026-12-03）：① 统计详情中心后端（zusage.py）修项目分页 KeyError、SQLite 双参 substr 漏滤孤立子代理、Windows CRT 1969-12-30..1970-01-02/3000+ 年时间边界崩溃、费用覆盖率改截断前全量组、SQLite URI 路径转义；② 统计详情前端/导出修 CSV cost_tier 恒空、自定义日期改本地午夜零点、搜索去抖重绘保焦点与中文 IME 组合态守卫、Escape 增 IME 守卫与 stopImmediatePropagation、窄屏 <440px 保留请求列并补费用/关键指标副行、恢复 Windows 原生下拉箭头与 color-scheme、移除 #zu-ud-style 上的 .zu-ud-dlg 类并入启动自清、趋势 explicit-zero 禁画 2% 假条与覆盖条对齐、补 aria-sort 与请求估价本地化 title、修正分页失败脏栈/定时器竞争与 pane 失效断观；③ 账号管家与远控身份桥修 remote-control-state 目录初始化与 ensureDataDir 白名单、remoteLogin 补 Windows enc:v2:os 密钥预热与 invalidate 竞态、状态文件带 accountId 且 invalidate 清理旧状态、连续失败保留 stale 摘要、fetchDetail 补 60s JWT 守卫、patch_install 卸载解耦 getLogin 补丁、inject-main remoteAccount 标识校验；④ 浮层收口：#zu-ah-panel 登记 00 启动自清/isOwnOverlay/OWN_LAYER_SEL、顶栏胶囊窄屏媒体查询收拢避让 Windows 标题栏控制区、.zu-ah-confirm 改 C.onPrimary 修浅/深色对比度、.zu-ah-select 补 color-scheme/option 配色、详情/创建确认补焦点回位与 Enter IME 守卫、turn-stats 缩水保持窗补时钟回拨守卫、.zu-ultra reduced-motion 下划线显式语义色。
     * → v562 资源中心设置分区指标行拖拽修复（issue #629，v561 已被宠物素材线在途占用）：document 级捕获 dragstart 对非 .zu-rc-mrow 目标不再 preventDefault——原先「非本方行也拒绝起拖」把宿主窗口内全部 HTML5 拖拽（文件树→输入框、选中文字拖动）在起拖阶段取消，打开过一次该分区后整个会话拖拽失效；行内交互控件（input/select/button）与本方行缺 data-zu-rc-mid 的既有拒绝语义不变。
     * → v563 侧栏「归档管理」快捷按钮：宿主项目侧栏工具条「搜索」按钮左侧注入一枚同款 ghost 图标按钮（新图标 ZU_ICONS archive、根登记 .zu-arch），点击打开宿主设置页直达「归档管理」分区；项目行「…」下拉另注入「归档管理」菜单项（克隆宿主项外观、fiber 上溯取 project.id 与归档分组 data-project-id 同源），点击关菜单直达并按 id+host 锚定对应分组——收起态先点 toggle 展开再 scrollIntoView、项目无已归档会话超时静默放弃、id 缺失降级只开分区，补 body 直属 MutationObserver+rAF 驱动瞬时菜单扫描——设置页已开时在 window 派发宿主分区意图事件（不落存储）、未开时写 sessionStorage 意图键后点宿主侧栏底部设置按钮由挂载消费直达、宿主按钮缺席时合成 ⌘,/Ctrl+, 官方快捷键兜底；外观整串复用宿主搜索按钮 Tailwind 类，setTimeout 自续约对账、位置漂移自愈、移动远控不启动。
     * → v564 「归档管理」入口扩展到项目行右键 contextmenu：右键菜单无 labelledby，菜单扫描改两形态——「…」下拉走 labelledby 链、contextmenu 凭 context-files 项加 pointerdown 与 contextmenu 捕获记录的来源行（8 秒有效期，v486 同款窗口与两路记录时机），菜单内右键不动记录、记录后补排扫描幂等注入置顶之前；右键监听与记录随 03 代际清理链摘除。
     * → v565 像素伙伴昼夜摆件可拖拽 + 位置记忆 + 输入区约束：摆件统一 pointer 事件按 5px 阈值区分单击（循环切换款式）与拖拽（setPointerCapture 跟手、transform translate 实时跟随）；落点偏移存 state.habDragX/habDragY 并落 localStorage zusage3.mascotHabDrag（00 分片 persist/开机回读），重注入与重启后还原；摆件 wrap bottom 由 -1px 修为 0 去除底缘溢出；拖拽约束=从舞台向上 closest 找宿主 contenteditable/textarea/文本输入框，rect 相交时沿穿透最短轴推出，摆件不进输入区、不挡打字；拖拽与恢复均钳制在视口内（4px 边距，防止拖出窗口丢失，恢复偏移越界时拉回并回写）。
     * → v566 状态条设置中心 V2：设置面板从锚定状态条改为应用视口内独立居中响应式窗口（最大 920×720 CSS px，按视口安全区与实际顶部标题栏高度自动居中，不读 bar/card 矩形，移除逐帧定位与 cardMode 空闲门放行）；三档导航宽度（208/180/52px 对应 760/540px 断点，取代旧 620px 阈值）；固定 48px 标题栏（≥36px 关闭热区）与底栏，移除常驻滚动文字按钮改用真实 overflow 渐隐；新增 document 级单活协调器 zuSettingsCoord 与单例无模糊遮罩 .zu-settings-backdrop（桌面模态 aria-modal=true、Tab 焦点陷阱、Esc 不穿透宿主、上层子弹窗退让与宿主原生弹窗防死锁、移动模式保持非模态居中），统一全部 8 处设置打开入口，分离 hideBar 临时隐藏与真实 dispose 清理，并补齐九处自有层登记对称。
     * → v567 问询面板让位：问询/权限确认面板卡（data-elicitation-dialog-card，v408 锚点）弹出在输入卡上方时，像素伙伴舞台按既有 250ms 节流检查跳到面板顶上方 4px（bottom calc(100% + lift)，groundY 复用队列/胶囊让位同一套），宠物不再遮挡提问文字、面板消失回落；多分栏取与输入卡水平重叠的最低可见卡、水平不重叠不抬；面板顶逼近窗口顶（<56px，与队列同阈值）经 zuMascotCheckPolite 置 polite hide 隐藏。
     * → v568 摆件落地语义：昼夜摆件拖拽松手后与宠物同款落回舞台底（y 归 0，输入卡顶缘地面），220ms cubic-bezier 平滑下落（与宠物 EndDrag 落地同参数）、兜底摘 transition 恢复跟手；持久化只保留水平落点（habDragY 恒 0），恢复不再读取旧悬空 y 值——存量悬空摆件随恢复一并落回地面。
     * → v569 摆件拖拽出口统一收口：真实环境的截图/通知/切窗会抢走指针，pointerup 永不到达而摆件留在空中——pointerup / pointercancel / window blur 全部经 habFinish 收口（仿 zuMascotEndDrag），取消路径同样落地并持久化；habDown 清掉上次落地动画 transition 残留保证跟手；cleanup 链同步摘除新增监听。
     * → v570 资源与性能中心同步上游 zcode-lagfix v0.4.6（perf-observe.md（git 历史）、perf-patches.md（git 历史））：① 遮罩项自检停用——读真实 computed mask-image 判定宿主是否已原生支持遮罩，宿主 4.1.2 起自动停用 mask 补丁；② 画面跳动归因 jump（第 16 个观测键，默认开）——≥120px 滚动、前 200ms 无输入，分类 follow/loadOlder/bottom/other；③ 左栏 nav 观测（[data-task-item-key] 顺序/滚动，不读标题）；④ 归因可信化——LoAF 明细增 fn/type/preMs/renderMs、注入尾拼 //# sourceURL=zusage-overlay.js、self 回调 ≥16ms、报告带 host 版本；⑤ stormGuard 实验补丁（默认关）——10 秒内 ≥6 长帧进入风暴期、300ms 地板；⑥ 日志轮转不覆盖——resmonLogMaxSeq 取已有最大序号+1，只增不复用；报告按首条样本时间排序。补丁 9 常规 + 5 实验，观测 16 键。
     * → v571 摆件地面与宠物统一：真机取证发现胶囊行/队列抬高舞台（lift）时，宠物地面函数对水平区间外的宠物补偿 lift 差值贴回输入卡顶缘，而摆件落地恒贴舞台底——在胶囊区间外松手即悬在 lift 高度（用户实报「停留在半空中」的真正根因）。摆件落地改用 zuMascotGroundY 同一函数（区间内贴胶囊、区间外贴输入框），AdjustStage 更新 lift 时经 rec.habSyncGround 同步落位，持久化恢复真实 y 并在首次地面计算后对齐。
     * → v572 切会话后摆件重回空中修复：切换会话重建舞台后首轮 AdjustStage 的 habSyncGround 调用点在 rec.targetLeft 赋值之前，zuMascotGroundY 因区间数据未就绪早退 0，把合法存档 y=52 覆盖成 0 并持久化（真机复现：拖到输入框上沿→切会话→蜡烛悬空）。摆件地面改用独立 habGroundY 公式（lift − queueLift / 无 lift 为 0）——摆件 transform x 以右端为基准恒负，对区间判定而言永远等价于 dock 区间外，天然不依赖 targetLeft；sync 调用移至数据就绪之后。
     * → v573 宠物素材库第三渠道 Codex Pets：添加宠物弹窗新增渠道按钮（https://codex-pets.net/，用户指定页），支持其安装命令 npx [-y|--yes] codex-pets[@latest|@semver] add <slug>（npm codex-pets 0.3.0 源码实证）——provider codex-pet-share、键前缀 cxp、渠道边界按合同七键归一化上游清单（实测画廊自有字段 kind 会被 validator 拒，2026-12-03 真机实证后修复）；resolve 两跳 share-data（pet.id 严格对账、downloadUrl 只认同站）后取单 ZIP ≤20MiB（内恰 pet.json+spritesheet.webp）（petZipRead 成对校验复用本地导入链）；无上游校验和标 no_upstream_checksum；主机白名单收 codex-pets.net，URL/分享页写法仍 unsupported_provider（无 URL 结构证据）。
     * → v574 资源中心「均衡」预设放开 ZCode 4.1.2：验收表新增 4.1.2 条目（同 4.0.0 七项：throttle/adaptive/switchGuard/hidden/paneSwitch/paneHold/refocus）——隔离第二实例真机验收：逐项装上（依赖项与 throttle 同开）全 applied、卸下无残留、配置逐字节恢复、热重载单层接管；空闲 A/B 交替 3×20s 帧 P95 持平（关 21.9–22.3ms / 开 21.9–22.8ms、长任务 0）；mask 不登记（真实会话消息层 computed mask-image 为 none，v0.4.6 自检自动停用）。宿主升级到未登记版本时均衡自动回到禁用。
     * → v575 峰谷倍率徽标闲时任务弹窗静默（model-peak-factor-badge.md（git 历史）「闲时任务弹窗静默」）：宿主 offPeak 建/编闲时任务弹窗（根 [data-testid="offpeak-edit-view"]，4.1.2 app.asar 取证）的模型选择器复用 chat-model-select-item 行 testid，全文档扫描把高峰横幅与当期倍率误挂进建/编任务现场——任务在闲时才运行，创建/编辑时刻的高峰信息对它不成立（用户实报）；行级新门 zuPeakOffPeakSuppressed 经弹层 role=menu 的 aria-labelledby 回查触发器、触发器落弹窗根内则整行跳过（不挂徽标、不入横条锚选），回查任一环失败按原行为注入（引擎改版静默失效原则不变）；抑制行上的上一代残留徽标与弹层内残留横条就地摘除，缺段降级兜底重建同样过门。
     * → v576 估算态去掉 reduced-motion 点状下划线（用户实报截图「117.0 t/s 带虚线下划线，请去掉」；真机 CDP 定位：系统开「减弱动态效果」时 v540 估算态指示从呼吸动画回退成静态点线下划线，经 .zu-live 文本装饰传到数值与单位两段）：回退分支只保留 animation:none，.zu-est 在 reduced-motion 下与普通数值面同观感，估算/完成态区分留在 aria/tooltip 全称；同删依赖下划线存在的 .zu-ultra 兼容色规则，speed-slot 断言改锁新形状。
     * → v577 更新检查期间「重启 ZCode」按钮保持可点（用户实报按钮无法点击，2026-12-03 实机：启动 auto tick 的版本检查在慢网下卡「正在检查更新…」约 2–4 分钟，待重启横幅配着两枚 disabled 重启按钮）：旧口径按更新器 busy（+issue #548 installActive）禁用/拒绝 relaunch，但 busy 覆盖整个检查+安装管线，而纯检查阶段不落盘、被重启打断无害（下轮 tick 重来）——改为仅 installActive 或 phase=downloading/updating（下载/安装窗口，release 下载前置 downloading、market 安装 CLI 前置 updating，先置 phase 再动文件）禁用；渲染端 syncUpdate 按钮门（09 分片）与主进程 pollPluginRequests restartBlocked（inject-main.cjs，受理与 quitNow 双核验点同步收窄，冷文件需完全重启）同款语义；v576 空号由并行会话估算态下划线批（.worktrees/fix-est-underline，已部署运行目录）预留。
     * → v578 项目行「运行中」转圈：收起的项目行（fiber props.isOpen === false）任一会话实时 phase ∈ { running, prewarming } 时在名称 span 前注入 12px 开口旋转环（用户规格 2026-12-03：仅收起显示、名称 span 之前；展开不叠加——宿主已在会话行转圈，与 unread 点同语义）。状态源=行 fiber 上溯（≤48 层）取 memoizedProps.tasks 的 __zcodeSessionActivity.phase，与宿主会话行转圈同源、controller 帧流跨窗口全局；不读 DB（用量完成才入库，表达不了生成中）；hasBackgroundWork 不点亮（v512 任务侧栏标识管辖）。1500ms setTimeout 自续约对账拍（收起行 phase 变化无 DOM 变更、纯 DOM 镜像抓不到，隐藏窗口只续约不干活），WeakMap 行归属 + 孤儿清扫 + 代际标记，fail-closed（fiber、tasks、project、isOpen、锚任一形态不符该行不注入），顶层零副作用随 spawnInstance 幂等启动、移动远控不启动；.zu-proj-run 登记 ZU_UI_ROOTS；⚙ 通用新增两开关（用户规格，均缺省开、仅显式 "0" 关）：项目行运行转圈（zusage3.projRunSpin，关即对账走孤儿清理摘存量）、会话行运行转圈（zusage3.sessRunSpin，关即样式表追加宿主原生行首转圈抑制规则——项目侧栏会话行与任务侧栏行两面 LI>DIV>.animate-spin，样式表按「代际+开关」签名重建）。
     * → v579 智能伙伴 3.0（smart-pet-behavior.md（git 历史）、smart-pet-physics.md、smart-pet-quota-notify.md、smart-pet-env-chat.md、smart-pet-config.md、smart-pet-center-ui.md、smart-pet-animations.md）：① 行为状态机与接线——宠物随会话工作相位、等待确认与终态显示状态气泡、本地碎碎念、手动睡眠三段睡姿（右键菜单或悬停按 S，睡着后单击只唤醒）与梦话，主伙伴优先发言；右键文档级单例菜单（和我聊天 T、碎碎念、查看额度、查询天气、播放动画、睡觉、回到原位、重载配置、宠物设置、设为主伙伴、下场）与键盘 T/S（T=和我聊天，睡着不响应）、悬停时 contextmenu 键/Shift+F10 开菜单（均文档级分发；modal 门只认打开态，开菜单键不再绑在不可聚焦的伙伴节点上——真机验收实证后修正），菜单打开让位、关闭经 onClose 钩子即时归还；② 统一物理——弹簧跟随、甩抛、弹弓甩出、伙伴碰撞与挤压缩放，唯一调度仍是既有 rAF 物理步，稳重/Q弹/欢乐三预设，自由停放甩抛与重力默认关；③ 额度情绪与系统通知——只消费既有额度帧按档位触发一次性动画与低余额提醒（阈值与冷却），系统通知默认关、窗口失焦才发、文案不含会话正文并按键去重；④ 环境与聊天——主进程环境服务（Open-Meteo 地名与天气、ipwho.is 出口 IP 粗定位；查询授权与 IP 授权两道独立的门、默认关、HTTPS 域白名单、缓存与取消）与独立聊天服务（独立历史、每日预算、无隐式 fallback、回复净化、取消与超时），渲染端聊天浮窗与天气卡；⑤ 配置与设置中心——行为配置 sidecar behavior-config.json（CAS 跨窗同步、默认值冻结、与旧 config.json 互不影响），像素伙伴设置改为三 Tab 紧凑中心（宠物管理、动画预览、互动设置）；⑥ 受信动画扩展——智谱娘专属 23 动作 72 帧内嵌分发，语义动作经 animations 映射到专属动作（工作相位、余额六档、睡姿三段、点击与碰撞），原生六宠新增蹲睡与趴睡两套程序绘制睡姿；⑦ 冷文件 inject-main.cjs 新增 pet 依赖注入（Python 运行器、聊天模型候选、可信窗口聚焦、语言与时钟），首次需完全重启。
     * → v580 重置卡镜像族去重（issue #658）：同一智谱账号在 bigmodel.cn 与 z.ai 两处登录态并存时，重置卡链的两族（RESET_FAMILIES）打的是同一个 reset/status（Bearer 同为 zcodejwttoken，仅 X-Bigmodel-Authorization 随族取键），返回同一份卡——徽标「重置 · 4+4」实为 4 张、悬停明细两组逐张相同。渲染端聚合层按未到期卡多重集合（5 小时/周桶 + 到期时刻）完全相同判为镜像族并入同组：只计一次、只展示一组，组头列出全部族名（BigModel / Z.ai）；展示条目取「未过期优先、新鲜度相同取带列表明细的一方」。两族卡不同照旧「2+3」分组，团队选择只认所选家族；主进程 reset 链与 quota.resets 协议不变（status 响应在宿主 schema 里没有账号标识，凭据里的身份字段无真实账号可核对，故按卡集合判、只有完全相同才合并）。v579 由并行的宠物素材线在途占用。
     * → v581 重置卡悬停明细补输出查询状态行（reset-card-mirror-families.md（git 历史）「状态行」）：「查询中… / 更新于 / 部分数据已过期，等待刷新」自 v135 起一直只计算、从未拼进 tooltip 输出（issue #658 审查顺带发现的既有死代码）；现随 rst-note 首行渲染（esc 后输出，与额度 tooltip 状态行同位），只遍历展示中的组——被并入的镜像族忙/过期不冒泡。规格、用户指南与行为级用例（更新于/查询中/已过期三态 + 镜像族不冒泡）随批。
     * → v582 ZCode 增强·队列卡住自动执行：宿主 v4 队列的自动提升闸门要求 goal target 落为 complete，而验证器可能永远不被执行（运行时命令队列滞留让续跑循环静默退出，2026-12-04 实测 7 条排队项永久卡死）——⚙ 新增「ZCode 增强」分区（basics 组，提示词增强之后；移动远控页隐藏）与首项「会话结束后自动执行排队问题」（zusage3.qAutorun 缺省关仅显式开）：heavy 拍按窄口径代点队首「立即」——面板 autoDrain=true 且队首 queued 未锁且快照 phase 非 running/prewarming 且 inputRouting.mode==="startNow" 连续滞留 ≥8s（ZU_QAUTORUN_STUCK_MS）才动作，fiber onSendNow 直调优先、DOM click 兜底，同项至多 2 次；autoDrain=false 的错误/手动暂停队列、运行中、编辑锁、桥缺失一律 fail-closed 不动作。行为级用例 overlay-zcode-enhance.test.cjs 随批。
     * → v583 ZCode 增强分区聚合搬迁（用户规格）：后台运行中标识、项目行运行转圈、会话行运行转圈、平滑打字光标、自定义项目图标（含状态行）、项目完整路径、命令中心加宽七行自「通用」区整体迁入「ZCode 增强」——行为键、行级 mobileMode 门与文案逐字节不变（分区整体在移动远控页隐藏，与各行原有移动端不渲染语义一致）；09 分片的 change 处理与 syncPanel 回填按类名认领、不区分分区，零改动。cmdk-widen 既有 panel 内相对顺序断言（pp→cmdk、langs→cmdk）在新位置天然成立。
     * → v584 队列卡住自动执行三修（PR #665 审查 MINOR-2/3/4）：①触发沿加实时快照复核——handleSnapshot 有 ≤2s 新鲜窗，陈旧缓存可能把用户刚发起的新轮判成空闲，而宿主 sendQueuedNow 语义是停当前轮再消费该项；live 读取本身抛错不放大（主门已按快照放行）、形状缺失按否决；②面板一拍断连不再清同 id 尝试预算（React 重渲染会重新获得 2 次配额，违反「同项至多 2 次」）；③fiber/click 双抛也计入 2 次封顶，不再无退避逐拍重试。testid 拼接（testId=base+"-"+suffix，packages/shared/src/test-ids.ts:885）与 asar 字面量核实随批记档（审查 MINOR-1 证据补全，零码改）。
     * → v585 队列卡住自动执行一修（PR #665 审查第 3 路 MINOR-1）：实时复核门的局部形状 fail-open 收紧——快照存在但 control/inputRouting 子对象缺失时原实现会放行（undefined !== "running" 恒真），与规格「形状缺失按否决」不符；现缺任一形状即否决。规格诊断行措辞随批（qAutorunErr 覆盖 fiber/click 两通道）。
     * → v587 资源与性能中心诊断落地：渲染端开销治理与报告修正（specs/pixel-mascot.md「调度预算与几何缓存」、specs/perf-lag-reduction.md 规则 19、specs/quota-chip-responsive.md、perf-observe.md（git 历史）、resource-performance-center.md（git 历史）、snapshot-revision-delta.md（git 历史）、resource-metrics.md（git 历史）、perf-patches.md（git 历史） §D、settings-center-v2.md（git 历史） §4）。① track 几何段信号驱动：内嵌形态静止、宿主自改 DOM、模态打开期间零几何读取——脏标（条面重建 / 滚动 / 让位解除 / ResizeObserver 尺寸 / 视口）才读几何，溢出对账不超过 250ms，探针签名缓存 + 三克隆一次布局，崩塌守卫改无布局读取的结构探针。② 宠物调度预算：物理环按需（全体演员静止不拉环）、运动中至多 30 步/秒（拖拽豁免保持每帧）、舞台几何 rec.geo 缓存 + ResizeObserver 失效（强制布局由每 250ms 降到不低于 1s 兜底）、不可见舞台降频整帧。③ 额度 chip 测量签名缓存：同快照渲染零布局读取，容器尺寸变化经观察行锚的 ResizeObserver 失效并即时重测。④ 观测器自身开销：帧链消费面收窄（补丁全事件驱动后不再有帧环消费方）、排帧回调 4 槽预分配、侧栏宽度改 ResizeObserver 驱动、长任务与 LoAF 增「以来累计」口径。⑤ 诊断报告对齐真实快照形状（DOM / 内存、插件版本、可见性），超标任务单列、补丁条目带 hint；持久日志转发每拍 20→50 行并带归因字段、三类丢弃分列；resmon_tool 文本日志解析修正。⑥ 补丁「未验收」原因分类码（版本未登记 / 该项未登记 / 实验项）与只读适用性探测 zuPatchProbe（门面 patchProbes() 按需调用、不进同步拍），设置页据此说明；登记表与验证门不变。⑦ serve 请求可选 since：三项修订号未变只回修订号，主进程回填后帧与全量同形、渲染端零改动、无 since 时逐字节同旧；常驻空闲 30s→120s。⑧ Windows 插件范围指标补齐：内嵌 ctypes 助手按拍单次读取 GetProcessTimes / GetProcessMemoryInfo / GetProcessIoCounters，PID 复用按创建时间守卫，diskIo 标 process-io-counters（含管道等非磁盘 I/O）。⑨ ⚙ 面板关闭态整树脱离文档：创建不挂载、打开挂回、关闭全路径摘离，sync / tick 调用时机不变；17 个不带归属记号的裸类选择器（含 tooltip 根 `.tip` 自身）列为已接受债务。⑩ 运维：deploy_hot --prune-backups 备份保留（每目标最新 10 个 + 24 小时地板）、doctor 备份积压中性行、Fastfetch 官方组件下载对瞬时失败有界重试。v586 由在途的 PR #659 占用。
     * → v588 归档菜单项记代际（每日巡检 WDA-91）：菜单项原不带 data-zusage-arch-gen，热重载时菜单开着——dispose 只摘工具栏按钮、新代 scan 见旧属性即跳过——会留下旧代项，点击走旧代闭包把分组锚定写进已停摆的 zuArchPending，锚定静默失效（重开菜单才自愈）；现与工具栏按钮同纪律：节点记代际、scan 原位摘旧代重注入、dispose 连本代菜单项一起摘（原编号 v586 已由在途 PR #659 预留、v587 由 #666 落地，随合并顺延 v588）。
     * → v589 溢出对账两道 250ms 门共用帧时钟（每日巡检 WDA-96）：trackOverflowPass 的档位探针门原自取 Date.now() 记 narrowCheckAt，与帧首 trackNow 记的 trackOvAt 相差几何段耗时 δ；届满轻量补账帧恰落在 [trackOvAt+250, narrowCheckAt+250) 窗口时对账门放行、探针门判未到期——欠账已销而档位状态机没跑，这次尺寸信号永久丢失（真机冷启动批次 14 次复现 3 次：拖宽窗口后仍停紧凑档、收窄后不进窄档）。现两处同记 trackNow（specs/perf-lag-reduction.md 规则 19），回归锁 tests/overlay-track-geometry「one clock for both gates」。
     * → v590 智能伙伴 3.0 界面反馈两条 + 五处实机发现的缺陷（feat/smart-pet-v3er-ui.md §4/§7/§8）：① 气泡贴可见头顶——05-pixel-mascot 的 zuMascotDraw 回传本帧实际绘制的最上行（actor.drawnTop）并新增 zuMascotHeadTop（原生伙伴取 drawnTop，图集伙伴取不透明包围盒顶），05-pet-behavior-runtime 的 bhvPlaceBubble 改以视口上沿为上界：停靠舞台只有伙伴盒子那么高，旧版恒判「上方放不下」而下翻，气泡压在状态条上（2026-12-04 真机）；② 右键菜单滚动条只在滚动时显示——空闲 scrollbar-color 透明，滚动区收到 scroll 加 .zu-pet3-scrolling、末次滚动 800ms 撤销，指针按在菜单内（拖滑块/按轨道）期间不隐藏，close 清计时器；只写标准属性，不写 ::-webkit-scrollbar（会把 macOS 悬浮滚动条变成常驻占位条）。③ 气泡被舞台重填摘掉后自愈——气泡是舞台子节点，zuMascotPopulateStage 的 innerHTML="" 会把它清掉而仲裁仍认为在显示，同一事件不再出现（热重载后配置帧到达即触发）；bhvSyncBubble 每拍核对元素仍挂在舞台上，否则按原事件重建（TTL 不重置），锚点改由 bhvAnchorActor 解析（事件 actor 失活时按 petKey 找现役同键 actor，再退到主伙伴）。④「预览对象」下拉恒空（用户反馈，真机定因）——petCenterClearChildren 写了 el.children.slice()，children 是 HTMLCollection 没有数组方法，真实浏览器里抛 TypeError 并被 zuPetCenter.sync 调用处的守卫吞掉：下拉 0 个选项、sync 自此中断（其后的预览 fixture 禁用态与互动设置回填不执行、接线时天气隐私面板挂不上）；迷你 DOM 夹具把 children 做成数组所以单测全绿。改 Array.prototype.slice.call；测试夹具补 HTMLCollection 形状的 children 用例与宠物分片静态禁令。⑤ 选中预览对象后页面卡死（隔离实例定因）——预览舞台的 childList MutationObserver 回调原走 petCenterSoloApply（先清静态框再重建），自己改舞台子节点又触发自己，渲染进程 CPU 100%+；回调改走幂等的 petCenterSoloSync（只在「目标未上场且没有静态框」或「目标已上场而静态框还在」这两种不一致时才动结构）。⑥ 原生伙伴永远对不上号——下拉的值是阵容键（g/c/k/d/w/m），舞台 actor 的 data-species 是种类名（glm/cat/cowboy…），旧实现拿键直接比种类名：原生即使在场上也被全部藏起来改画静态帧，静态帧又把键当种类名传给 zuMascotDraw，画出来是空白；改为经 05-pixel-mascot 的唯一映射表 ZU_MASCOT_PETKEY_NATIVE 对号（mini 组按 m0–m2），静态帧按种类名画（mini 组取 cowboy）。用例里的 actor 改种真机形态的 data-species，取值来自真代码（zuMascotNativeList / zuMascotActorPetKey），不再手抄。⑦ 第三方素材的静态帧永远空白（隔离实例定因）——zuPetClient.loadAsset 命中素材缓存时同步回执（先看过「宠物管理」页缩略图后的常态），而 petCenterStaticPreview 是先取素材、后把画框挂上舞台，回执那一刻画布还没连上，按「画布已不在」直接放弃；改成先挂画框再取素材。
     * → v591 智能伙伴「发送测试通知」结果反馈 + 临时让位（用户反馈「点击后看不到，被设置弹框遮挡」）：测试通知是主进程直发的系统通知，点完原先没有任何反馈（成功失败都不显示、伙伴也不演出），用户以为被设置弹框挡住。现在点击即显示「正在发送…」，回执后按形状给结果（已发送请看屏幕右上角 / 系统没有显示请查系统设置与专注模式 / 不支持 / 需更新主进程 / 无回执）；主舞台伙伴演出与该类别真实事件同款的气泡与语义动作（goal 即 success、waiting、error、exhausted 即 lowQuota 与 balance-empty；显式 TTL 与独立合并键）；演出确实排上才把设置面板与遮罩加 .zu-pet3-peek（visibility:hidden，保持打开态）临时让位 4000ms，到点原样回来并把焦点还给测试按钮；closeSettings 调 zuPetCenter.endPeek()、sync 遇新 DOM、离开预览或销毁都即时结束让位。顺带修复原有缺陷：主舞台解析钩子 zuPetQuotaStageOf 从未在真机登记成功——05-pixel-mascot 的 zuMascotBoot 以 typeof 守卫要求变量已存在，却没有任何分片声明它（单测夹具预置了 null 所以一直全绿），余额变化提醒的伙伴气泡因此从不出现、通知演出也找不到舞台；现由 05-pet-quota-runtime 声明该 var，并补「不靠夹具预置」的登记用例与对照。
     * → v592 行为配置数值滑块跟 schema 上下界并带实时读数；「AI 碎碎念日上限」不再受 AI 自动碎碎念开关限制、上限由 100 提到 500（用户反馈「滑块无法拖动 / 100 太少」ig.md）：这个设置页的数值滑块原先都没写 min/max，按浏览器缺省 0–100 计，输出预算（64–1024）、梦话最长间隔（10–180）这类滑块够不到合法值，AI 碎碎念日上限也拖不到 100 以上；现在 min/max 取自 05-pet-config-core 的 ZU_PET_CFG_UI（先界后值），行内加 .zu-pet3-val 实时读数。日上限按用户要求提升到 500（渲染端 schema、主进程 08-behavior-config 两处类型与 13-chat-service 的回退判定同步），并从依赖禁用表摘除：数值先设好，开启 AI 自动碎碎念后生效。
     * → v593 智能伙伴「聊天模型」改为一个下拉（用户反馈「模型改为下拉框选择可选择的，可参考提示词增强中的配置来源」，用户选定「一个下拉选模型」chat.md §3.2/§4）：高级配置里原「聊天模型（跟随 / 固定）」下拉与「固定模型的供应商」「固定模型的模型名」两个手填框合并为一个 select.zu-pet3-modelsel——手填两格必须逐字符对上主进程白名单且互相配套，否则聊天恒报 model_unavailable。第一项「跟随当前模型」，其后按供应商分组（optgroup，名为空用 id；多于一个供应商时选项带供应商名）列出全部可用模型，同一供应商内只差大小写的重复写法只留规范写法；选模型一次写 chat.mode / providerId / modelId 三键，选跟随只写 mode（已存的一对保留）。列表来自新增只读动作 pet-lib-chat-models（13-chat-service 把 deps.chatModels() 白名单原样透出，只含 providerId / modelId / providerName；puller 的 chatModelCandidates 条目新增 providerName 供分组标签），模块级缓存 5 分钟、失败退避 30 秒、聊天能力缺席不发。已存的一对不在列表（供应商丢了 Key / 旧版手填）时追加「已保存（不在可用列表）」原样显示并提示，不改写用户配置；选项按签名重建，不在每次回填时重建 select。失去使用方的手填框通用路径（.zu-pet3-text 的回填 / 写回 / 样式）一并移除。同一分区的摘要行（.zu-pet3-chat-status）改读已存的 chat 段：固定时显示模型名、跟随时显示「跟随当前会话」——此前读 zuPetChat.status().model，该字段从不存在，摘要恒显「跟随当前会话」。
     * → v594 「查询天气」点了没反应（用户反馈t-pet-behavior.md 菜单项）：四处断点。① 右键菜单「查询天气」读 sidecar 的 weather.city，而面板填的城市只记在内存、从不落盘，空城市被主进程拒后一律显示「天气暂时查不到」；现在面板点查询、点候选都把城市名写进 sidecar，菜单在没设城市、同名地点未选定两种情况下改为指引去哪儿弄。② 同名地点点候选只重发城市名，主进程再次判成 ambiguous 且候选被清空，等于点了没点（严格同名规则下多数常见城市名都会撞上）；现在点选带该候选的坐标（pet-lib-env-query 新增可选 latitude/longitude，仅 city 模式），主进程按坐标在刚才列出的候选里认人（候选缓存有效期内零联网，缓存丢了联网取回再认），认定后记住地点，之后只带城市名（菜单）也直接采用；坐标越界、单边、ip 模式带坐标一律 invalid；撤销同意与 dispose 清候选缓存。③ 完整天气面板此前没写过样式（按钮粘成小字）；现在有行布局、药丸按钮、候选药丸、结果卡（地点 / 气温 / 观测三行，署名只在面板底部），空城市在面板本地拦截不发请求。④ IP 粗定位从未成功过（用户实际用的就是这一档）：请求 ipwho.is 时带了 fields，接口只返回列出的字段，而 fields 没列 success，解析却硬性要求 success 为 true，每次成功都被判成「未查到」；现在 fields 显式列 success（实测成功回 success:true，保留地址 / 非法地址回 success:false，照旧不采信），测试替身改按真实语义只回列出的字段。点选的记忆存渲染端 localStorage（zusage3.petEnvPick，键为归一城市名；sidecar 键集严格校验不便加键），面板查询与右键菜单都据此带坐标，主进程重启后也不用再选一遍；撤销同意即清。⑤ 选了「IP 粗定位」后整行「城市输入 / 查询 / 取消」被一起隐藏，面板里没有按钮可点，只剩一句「未查询」（用户实际用的就是这一档）；现在 IP 模式只藏城市输入框，点查询发 ip 模式请求、不写城市。独立审查收口三条：坐标对不上任何同名候选时不替用户改选、照旧重列候选（规格与注释对齐）；面板重挂时结果卡按当前视图重画；env-get 回执带来源与 approximate，面板重挂或渲染端热重载后 IP 来源的缓存天气仍标「按 IP 粗估」。独立审查 R3 收口两条：⑥ 面板挂载时写死手动城市而 cfg 订阅不重放现值，已是 IP 粗定位的用户重开面板看到的是手动城市被选中、城市输入框露出来，点查询按城市模式发（实机复现：发出的请求带记住的城市与坐标，模式却是城市）；现在挂载按 sidecar 现值回填（模式单选、授权勾选、已存城市预填输入框，不写 sidecar）。⑦ 菜单在 IP 粗定位档而 IP 授权没开时指引去天气与隐私里勾 IP 授权，不再落「天气暂时查不到」。
     * → v595 聊天浮窗 UI 优化 + 可拖动（用户选定四项全做、拖标题栏、位置与大小只在本次运行记住）：标题栏可拖（Pointer Events + 指针捕获，监听器只挂浮窗自己的节点，整窗钳在视口内），右下角把手可调大小（最小 280×220、最大不超视口），位置与大小记在模块状态、关闭再开沿用、重启或热重载后回默认、不写 localStorage，浮窗开着时跟随宿主窗口缩放（resize 监听随浮窗开关挂摘，否则贴边的浮窗会整个跑到屏幕外）；「历史轮数 / 模型来源 / 清理历史」从底部一行收进标题栏「⋯」菜单（浮窗内绝对定位，点菜单外 / Esc / 关窗收起，Esc 先收菜单再关窗），底部只剩状态文案与今日用量；消息气泡加「角色名 · 时间」，长消息按整行折叠为 5 行、右下角「展开」提示（只有长消息可折叠），字号放大一级；标题改用宠物显示名（取不到回「伙伴」）；发送 / 停止合成一个按钮；输入框高度随内容自适应。浮窗几何与宠物键映射是 05-pet-chat-core 的纯函数。
     * → v600 「查看额度」点了没反应：这条菜单以前只发刷新、从不出明细泡（只有额度档位刚好变差才说话），用户侧就是「没反应」；现在立刻出缓存里的明细泡（纯函数 zuPetQuotaDetailText：最高档短语 + 方案名 + 各窗口已用%，余额类型出余额；smart-pet-quota-notify.md（git 历史） §1.6/§2），缓存不可用就说「额度暂时查不到，稍后再试。」并等刷新之后的那一帧补一次（换源 / 点击后超过 60 秒作废，判定都在 onFrame 内、零定时器）；来源消失时连主显源一起清掉（报「没有来源」而不是「查不到」）。
     * → v601 「播放动画」的动画名改为中文：右键菜单「播放动画 ▸」的二级条目以前直接显示内部动作 id（balance-full、sleepCrouchStart…）；
     *     现在按界面语言显示动作名：动画能力核新增 ZU_PET_ANIM_NAMES（全集 60 项中英名；其中 30 项与预览页姿态按钮的既有文案逐字相同，
     *     同一动作全插件只有一个叫法）与门面 zuPetAnim.name(animId, langEn)；条目 id、顺序、禁用态与原因都不变，不在表里的 id 原样返回
     *     （smart-pet-animations.md（git 历史） §9；预览按钮文案与名表的一致性由 overlay-pet-anim-core 测试守住）。
     * → v603 套餐限额恢复自动续跑：宿主 5 小时限额横幅（v4-session-quota-banner）在场即记录会话与重置时刻，到点（+90s）经 quota-refresh 强刷确认额度恢复（fiveHour 窗口 percent≤90 或重置时刻前移；无数据按宿主时间放行）后，复用 v108 兜底通道（官方 E2E 输入桥 setText + 发送键 click）向同一会话发送固定续跑文案，只发一次；门控前置（会话切换丢弃/流式中不打断/草稿非空不动/桥未就绪与发送键不可用 +2min 重试、至多 3 次）；30 分钟冷却防循环；进程级单例观察器 + 30s 自续约链（stale 自停），无 body 浮层无样式表；⚙ 套餐额度分区开关（zu-qresume，zusage3.autoResume 缺省关显式 1 开，关闭零足迹）；额度 chip tooltip 增挂起/已发送/放弃状态行（zuQarTipStatus）；inject-main、快照协议、Python 零改动
     * → v604 审查修复批（自动续跑）：重试排程随 attempts 落镜像，3 次预算跨热重载成立（原实现镜像 attempts 恒 0、换代重置预算）；额度展示特性门（planQuota）关闭时跳过确认按宿主横幅时刻放行（quota-refresh 该状态下静默无操作，原实现会空转 3 次误判放弃）；多源 fiveHour 窗口同时匹配改 AND（别家账号先恢复不早发）；v4-stop 按几何可见判定（display:none 残留节点不再把可发送误判成生成中）；FATAL qrErr 计数与 qrErrLast 异常串分离
     * → v605 复审修复批（自动续跑）：额度确认的 matched 只计 ok 且非 stale 的源——快照对失败源保留最近成功窗口并标 stale，双端点其一持续 401 时其陈旧 percent=100 曾把可发送永久否决成 gaveup（全 stale 时按无匹配落回宿主横幅时刻放行）；镜像补 nextTryAt 并在读回时保留（原实现热重载落进重试窗口会把剩余预算按缓冲时刻提前烧掉）；镜像形状锁与规格 §6 同步
     * → v606 限额恢复自动续跑开关迁区（用户规格）：行自「套餐额度」分区整体迁入「ZCode 增强」分区首位（q-autorun 之前），文案逐字节不变——该功能不依赖额度 chip 显示，放额度分区受 planQuota 特性门连带隐藏反而错位；09 分片两处 planQuota 变更白名单摘除 zu-qresume（分区外不再受特性门拦截，change/syncPanel 按类名认领零改动）
     * → v607 限额恢复自动续跑提前恢复检测（用户实问「用了重置卡能否检测到」）：原实现只认宿主横幅标定时刻，重置卡提前恢复时白等到点；现挂起满 5 分钟起经 quota-poke 软刷新（30s 防抖、门关不发），额度数据明确显示已恢复（fresh 源 percent≤90 或重置时刻前移，stale 源不参与）即提前续跑，仅发一次与既有门控不变
     * → v608 与 main 合流（宠物线台账 v590–v600 并入；其 v595/v600 与本线初版撞号、b7b14458 已记载顺延事实，本线 v603–v610 为顺延重编，撞号双方条目并存）
     * → v609 复审修复批（自动续跑提前检测，第 4 轮 3 MAJOR + 2 MINOR）：额度数据整体缺席（quota_enabled 关且无重置徽标链时主进程从不推 quota 键）对早发 fail-closed——原实现在两条缺席早退上无视 forEarly 恒按「无匹配放行」，零证据即发送且横幅在场时每约 35 分钟白发一条；早发尝试独立预算 3 次（进程内 earlyAttempts/earlyNext/earlyDone，不落镜像不烧到点预算），到点分支加 resetAt+90s 守卫——原实现早发 defer 的 +2min 会塌缩到点前到点路径（无匹配放行提前 37 小时发送 / 预算提前烧光到点永不触发）；撤除 quota-poke 软刷新（实测 poke 只触达重置卡族 resetStates、从不刷新适配器源 states，早发检测实际依托既有 10 分钟 TTL 低频轮询，恢复后 ≤约 11 分钟可检出）；测试夹具横幅时刻改动态生成（写死日期到点即腐烂）
     * → v610 复审顺手修（自动续跑第 5 轮 3 MINOR，无 BLOCKER/MAJOR）：宿主改口出新重置时刻时早发三字段（earlyAttempts/earlyDone/earlyNext）一并归零——原实现旧窗早发预算耗尽会封死新窗的提前检测（到点路径不受影响）；条目形状注释补 early 三字段；早发用例标题与「不新增任何请求」断言对齐
     * → v611 台账补记（无新行为，纯溯源回填）：状态轮播扩展词包「补开落盘覆盖用户配置」修复（issue #637 / PR #642，2026-12-03 合入 2861f9d9，合并时漏记台账）——v1.5.30 起 PACK_META 首次多包，存量配置 knownPackIds 缺新 id 即 merged=true，原实现在字段合并中途把仍是默认值的 base 写回 localStorage，customPhrases / appearance / whaleTail / whaleTailMotion / schedule / activePreset 被默认值永久覆盖，当次运行不可见、下次重载才暴露；修复把补开落盘挪到 try 块末尾（05 分片，全部用户字段回填后才写、合并中途抛异常不落盘），回归用例锁定六组用户字段存活（tests/overlay-status-rotator.test.cjs）
     * → v612 磁盘容量展示改十进制 GB（2026-12-04 用户反馈 mac26 资源中心「95% 438G/460G」与系统设置「已使用 406.56GB/494.38GB」对不上；实测定因＝1024 进制 GiB 标「G」天生差 7.4% ＋ statfs used 是整个 APFS 容器已用（含系统卷/Preboot/VM/本地快照），与设置「已使用」的数据卷类别口径不同源，数值本身无误；v611 号在 rebase 时已被台账补记占用、顺延重编）：zuRcFmtBytes/zuRcFmtBytesFull 与 sysFmtBytes 增 dec 参数（1000 进制 KB/MB/GB/TB 带空格），磁盘专用 6 处切换——资源中心「项目卷占用」sub、系统 Tab 卷表三列、状态条 chip 面 DISK 段、系统 Tooltip 磁盘表三列、chip aria「磁盘可用」；内存/网络速率/目录扫描字节仍二进制；口径差说明写入 statusbar-system-status.md（git 历史） 磁盘条与 resource-center-ui.md（git 历史） 系统 Tab 条
     * → v613 宠物中心两处真机缺陷修复（12-04 隔离实例 G01 矩阵实测）：①「我的宠物」卡窄卡（容器宽 ≤520px）头部改两行网格（标题+添加同行、计数第二行）、内置横幅 order 移到列表之后——en+125%+342px 内容宽+横幅在场时头部换行三次（+63px）加横幅三行（约 102px），首个素材行 bottom 640 超出正文底 572（A08），A08b（无横幅）即通过；②弹框关闭/取消时经 zuPetClient.withdrawQueued() 撤回渲染端队列里尚未被泵取走的 pet-lib-resolve/import-local/install 请求（失焦窗口的泵数秒一拍，此前 Esc 关弹窗后安装仍装完）；已被取走的请求由 taskId pet-lib-cancel 兜底，撤不回的边界写入 specs/pet-library.md「中止在途任务」
     * → v614 petdex ZIP 本地导入兼容（issue #672，与 v613 并行开发、顺延跳号；petdex 画廊 ZIP 的清单 id 常带大写/下划线等本地导入直拒的写法）：主进程本地导入把清单 id 显式归一化（NFKC→小写→非法字符折叠为 -，归一不出合法 id 报 manifest_bad_field、detail 为 id/displayName/description 之一），成功安装的 plan.warnings 带 id_normalized，并把 macOS 打包遗留的 __MACOSX 条目按前缀忽略不提取；渲染端 petLibWarningText 增 id_normalized 双语警示文案，petLibErrText 的 manifest_bad_field 仿 unknown_manifest_key 把 detail 以「 (id)」式后缀缀在文案后（文案本体不变）
     * → v615 远端徽标「未同步」警示态（issue #670：远端会话状态条全 0 与真实 0 不可区分，原因只在悬停 tooltip）：远端查询从未成功（remote_missing 且非 stale）时 ☁ 徽标升为「远端未同步」，tooltip 首行通告「远端查询未成功，下面的 0 不是真实用量」（与 stats_error 同一通告标准）并带原因原文；未配置任何远端目标（remote_enabled=false）时补部署/配置指引——与「不在本地库」徽标共用同一段文案（07 分片提取 remoteSetupHint）；08 分片 view 组装补 remote_missing 字段（mobile 分支恒 false）；stale 显示最后成功数据、remote_empty 是远端真 0，两者保持「远端」原样；数据口径不变（仍不借本地），tests/overlay-remote-badge.test.cjs 锁定四形态
     * → v616 自动使用 5 小时重置卡设置 UI（auto-reset-card.md（git 历史） §6b；主进程链已随 PR #677 合入 481cc85d）：⚙「ZCode 增强」分区第三项（自动续跑/队列自动执行之后）——开关行 + 参数卡（已用阈值%/距重置下限/卡到期上限/冷却/快查间隔五个数值输入 + dry_run 勾选 + 保存按钮）+ 状态行（待命/已关闭/验证模式/已冻结:原因/冷却中 Ns + 最近决策或核销摘要，禁用时参数卡置灰）；回填与状态读额度视图 quota.autoReset（同批视图追加 cfg 数值摘要加法字段，quota-client 侧），写入走主进程动作 auto-reset-card（inject-main 按键白名单 7 键加类型/范围校验，非法整包拒绝；与现有 auto_reset_card 深合并后 updateConfig 整键替换，cfgCache 失效、广播并 tick 立即重评）；开关乐观翻转失败回滚（quota-reset 同款）；读路径不变（quota-client 自读 config.json，updateConfig 原子替换即 mtime 失效，读写零耦合）；降级两态：旧 quota-client（视图无 autoReset 字段）整块置灰「需更新插件」、旧 inject-main（动作 unknown）保存置灰提示需完全重启（insights-entry 模式）
     * → v617 自动使用重置卡设置微调（12-05 用户验收）：已用阈值下限 50 放宽到 10（用户拍板「不浪费临期卡」低阈值策略；设置校验、输入框 min、主进程白名单、引擎归一化四处同步，spec 表同步）；保存校验失败提示从笼统「保存失败」改为指出字段与合法范围（showSettingsFeedback 加 detail 第三参、既有调用不变）；状态头换行反馈经真机 CDP 复核为重启前旧构建渲染，现行内渲染正确未改码
     * → v618 移除验证模式（dry_run，12-05 用户拍板「普通用户看不懂」）：开启即真实核销，不再有演练态——⚙ 参数卡删「验证模式」勾选与对齐垫片、状态行删「验证模式（不实际核销）」分支、保存不再提交 dry_run、记录事件删 dry 类；引擎删 dry_run 键（normalize 默认与解析、首评命中与复核后两处 dry 短路、视图 dryRun 字段）、主进程白名单删 dry_run；安全边界回归「默认关 + 三条件 AND + 核销后冷却 + 异常自动暂停」；既有配置里的 dry_run 键成无消费残留（配置契约保留未知键，不清理）
     * → v619 自动核销记录弹框重做（12-05 用户验收三条）：①v613 只建了标记没建样式、表格裸排进设置卡——补齐统计详情同款模态卡（背板 fixed 居中 + color-mix 背板、图标+标题+副题头、粘性表头表格、口径脚注「仅存本机内存」、×/遮罩关闭沿用既有接线，z 走 --zu-ui-z-modal 惯例、阴影用本文件 0 8px 24px 惯例值）；②时间精确到秒（arcFmtClock 加 sec 参，状态行摘要仍分钟）；③核销成功行展示重置前/后剩余——引擎 ok 条目附 bf（=100−命中已用，创建即写）与 af（成功后首次新鲜 bigmodel 结算 autoRestoreFill 就地补，入口 settleOk bigmodel 分支；均加法字段），渲染端说明列格式化「剩余 bf% 改为 af%」，其余行仍「p% + 说明」；④弹框被设置面板容器的 transform（fixed 的 containing block）困在面板盒、左半被导航遮住（用户实拍）——09 arcLogDlgEl 在打开时把节点迁挂 body（关面板收起、dispose 摘除、面板重建新标记让位既有副本），容器规则 .zu-settings/body 双前缀、后代规则单类；⑤记录降噪（用户拍板「只记录使用前后的时间」）——引擎删三条件未达的节拍跳过日志与 fire 事件（每 60s 一条「已用未达阈值」刷满 30 条），只留 hit/ok/veto/fail/freeze/thaw，渲染端 arcEventLabel 删 fire 与跳过 reason 映射
     * → v620 自动核销触发条件说明改人话并随参数实时变化（12-05 用户要求「改为人话、随下面配置变化，让人知道什么时候会触发」）：原固定术语句（「额度将满（默认 98%）且距自然重置超过 2 小时…」写死默认值、与实际配置脱节）换成 arcDescText 按 5 个输入框当前值拼句——「当 5 小时额度已用 X% 以上、距离自动恢复还超过 Y 分钟、且手头有 Z 分钟内要过期的重置卡时，自动用掉最早到期的那一张（三条都满足才会触发）。用完后 C 分钟内不再重复用；连续出错会自动暂停。」（max_card_expire_min=0 显「有未过期的重置卡」）；09 syncArcDesc 读输入框 DOM（编辑中即为未保存的草稿值），syncAutoResetBlock 尾部与 .zu-arc-num change 委托两处刷新；输入不完整显填写提示；⑥同批修真机缺陷：.zu-arc-num 的「编辑中不回填」脏标记 state.arcDirty 关面板不清——改了没保存就关掉，重开的面板停在被放弃的草稿上（清空过的输入框显空框、说明显「请填写完整」），不按已保存配置回填；closeSettings 清该标记
     * → v621 五键下限统一为 1、快查间隔下限 由 60 改 30 秒（12-05 用户拍板）：设置校验/输入框 min/主进程白名单/引擎归一化四层同步（min_reset_remain_min 与 max_card_expire_min 下限 由 0 改 1、high_water_poll_sec 由 60 改 30）；「卡到期少于」原 0=不限 语义随之移除（判定函数与提频函数删 0 分支、说明文案删「未过期」分支）——**存量配置里的 0 属阈值损坏 fail-closed 暂停并提示，绝不静默钳成 1 分钟**（那会让卡只剩 <1 分钟才触发、功能悄悄失灵）；提频地板常量 AUTO_POLL_FLOOR_MS 新增并同步 30s（原写死 Math.max(60000,…) 会让 30s 成为假开关），默认值仍 60s。**同批修真机实证的缺陷**：存量 max=0 让引擎 fail-closed 暂停，但配置损坏路径早退不推 onUpdate——面板停在旧帧、仍显「待命中」+ 旧值，用户完全不知道功能已停；修=maybeAutoReset 在 configError 状态翻转（出现/修好）时各推一帧（非每拍刷屏），且损坏时视图改下发 5 键原始配置值（autoRawCfg 白名单）而非钳位值（存量 0 被钳成 1 会显一个「看起来合法」的数掩盖真实配置）——面板原样回显那个 0，配「配置无效已暂停」提示引导修正
     * → v622 「保存」「查看记录」并入参数网格末位（12-05 用户要求「移到上方少占一行」）：原独立按钮行白占一行高度——.zu-arc-actions 移入 .zu-arc-grid 当最后一个 flex 子项，margin-left:auto 贴行尾（紧跟第二行「快查间隔」右侧空位），窄面板放不下时随 flex-wrap 自然换行；测试锁 DOM 嵌套（网格开标签小于按钮行小于网格闭标签）与 CSS（margin-left:auto）两条，两个变异（挪回网格外 / 删 margin-left）均被杀
     * → v623 审查修复批（review-fix-merge 四处）：①记录弹框节点带实例令牌 __zuArcOwner（取设置面板的 settingsOwnerId），查找/关面板收起/dispose 摘除只认本实例节点——多窗格多实例共享 body 时，B 实例曾删掉 A 的节点，A 的「查看记录」此后永久失灵；②「开关重开解冻」的边沿挪到保活入口 autoKeepAliveBigmodel（activeSet 路径，tick 与 view 每拍必经），观察到关闭记一笔、再观察到开启即解冻，不再依赖关闭期间恰有一次成功结算；③配置损坏的判定排在退避早退之前，退避窗内「最近决策」不再停在上一拍，并删掉与结算后常规推帧重复的翻转推帧分支（此前引入，任何调用点之后都紧跟一次常规推帧）；④弹框未显式打开（hidden !== false）时同步为空操作——不渲染行、不补图标、不迁挂，迁挂与图标克隆都发生在真正打开那一步：此前实例启动即克隆图标，图标源缺失时抛错会让整个浮层实例起不来（全量回归 512 例红灯、overlay-bridge 76 例的根因）；关闭靠节点自绑 click（背板或 × 收起，监听只绑一次）与打开期间挂 document 捕获阶段的 Escape 监听（关闭/关面板/dispose 摘除：弹框登记为子模态后面板自身的 Esc 处理会整体让位），原生配色 color-scheme 随 html.dark；⑤弹框根 .zu-arc-logdlg 按文档级约定登记（ZU_UI_ROOTS、启动自清、no-drag 自有规则、tip 外点豁免、inModal 豁免、isOwnOverlay 与 OWN_LAYER_SEL、性能观测自有 UI、设置面板子模态白名单、设计系统 §11 浮层表），颜色改走宿主变量透传并删掉节点上手写的 6 个 Token 声明（真机实测主题类在 html 上、body 作用域继承深色值；手写声明既多余，又被 Token 包装棘轮判为裸出现）。测试补：弹框归属/关闭/空操作/十处登记四条、渲染端新下限校验（0/0/29 拦下、1/1/30 放行）、开关边沿与退避窗各一条集成用例；⑥主进程写动作 auto-reset-card 白名单只认自有键（constructor / __proto__ 这类原型链名字曾可绕过「未知键静默丢弃」）；⑦触发说明措辞：「距离自动恢复」改为「距离5 小时窗口」（12-05 用户要求）。新增断言逐条做过变异验证，全部被杀
     * → v624 悬停查看即拉新扩到额度链全集（原编 v616，与自动核销设置线撞号按合入顺序顺延）（用户规格：悬停额度 chip 或重置卡徽标出现 tooltip 时立即更新一次，1 分钟防抖）：01 分片 showQuotaTip/showRstTip 发 quota-poke 带 reason:"hover"（浮窗悬停同链；徽标自 v361 的裸 poke 升级），额度/徽标两 tooltip 文案同步；主桥（inject-main.cjs quota-poke 段，冷文件需完全重启）按 reason 分流到调度器新 pokeHover——HOVER_POKE_GAP_MS=60s 事件节流（与数据龄无关、节流先行）+ 唤醒 activeSet 内 ok 态适配器源与 ok 态重置族置 nextAt=0 立即 tick(false)，失败/冻结/在途/disabled 不唤醒（pokeReset 纪律同款），旧调度器无 pokeHover 时降级 reset 族 poke；visibilitychange 的裸 poke（v361 语义）不变
     * → v625 自动核销对已移除的 dry_run 做 fail-closed（12-05 用户「全做」拍板）：dry_run（试运行模式）v617 起整键移除、引擎不再读取，此前存量配置里留着 dry_run:true 会被无视——以为还在试运行的用户会真实烧卡。现在开关开着且 dry_run:true 时归一化判 configError:"dry_run removed"，与阈值损坏走同一套暂停（判定 config_error、不提频、视图可见）；dry_run:false 与开关关着不拦，阈值同时损坏时先报 threshold invalid。出口只有一个：设置里点「保存」——主进程写动作 auto-reset-card 在参数保存（补丁含数值键）时删掉这个存量键，只拨开关（补丁只有 enabled）不删，拨关再拨开仍是暂停。渲染端：状态头只放短句「已暂停：点「保存」恢复」（开关行只有一行宽），原因与出口放触发说明那一行、此时不拼触发说明。inject-main.cjs 属冷文件需完全重启
     * → v626 自动核销设置的保存 / 开关反馈内联到状态头之后（12-05 用户要求：不要放设置底部——底部那条反馈行所有分区共用）：「保存」与开关此前借用面板底部的全局反馈行（操作已发出，等待确认… / 已保存 / 校验失败原因 / 保存失败），现在写在开关行状态头之后的 .zu-arc-feedback（读作「· 待命中 · 判定 62% · 已保存」），与状态头并列、互不覆盖（状态头由额度视图每帧刷新）；文案不变，只描述最近一次点击，编辑任一参数即清
     * → v627 限额恢复自动续跑：两阶段发送 + 跨会话识别与自动切会话（真机事故修复；原编 v625，先后与自动核销设置线（v625）、自动核销内联反馈批（v626）撞号，按合入顺序顺延至 v627）：宿主 v4 发送键 disabled=!canSend、canSend 的必要条件是草稿非空，空草稿时恒 disabled；旧实现在写入文案之前判定 send.disabled，到点三次尝试全被挡成「+2min 重试」后放弃（2026-12-05 Goal 会话 05:49 触限、06:03 重置未续跑，自 v596 起真机从未可能成功）。改为写前门控只查发送键节点在场，写入文案后经 MutationObserver 等 React 提交移除 disabled 属性（微任务送达，不受隐藏窗口定时器节流影响）再复核会话身份与草稿并点击，deadline 3s 兜底；超时/抛错清回空草稿后计一次尝试，复核不过（会话切换/用户改动草稿/发送键被 v4-stop 顶替）不发不误清；等待中条目标 sending 防重复尝试，关闭开关即中止在途等待。跨会话识别（同日续：用户三次点开中断会话各只停留 3～6 秒，30 秒对账拍没等到；中断会话不在前台时插件无从动作）——zusage.py 在桌面快照顶层 quota_interrupted 列出「被 5 小时上限（1308）中断、其后无活动」的主会话（48 小时内，lean 链/远端不带；WorkBuddy 宿主不支持本特性），对账拍据此武装 db 条目；到点没有会话区时等用户空闲 30 秒点侧栏 task-item 切过去，切换在途按 200ms 唤醒间隔续拍到会话区与输入桥就绪（就绪前不计尝试），发完切回原会话——宿主接纳这一条（清空输入框与草稿）即切回、不等固定延时，兜底上限 1.5 秒，发送成功后一律切回（可抢视图），没发成且用户已自行切走则不抢（多窗口 localStorage 认领互斥、同一条目每轮最多切 3 次）；扫描见已到点的在场条目即挂 200ms 一次性唤醒（到点即办）；终结条目不再被同一张横幅立即顶替、静默丢弃后 2 分钟再武装间隔、放弃后 10 分钟同一中断再来一轮（预算归零）；额度 chip tooltip 增「其它会话待续跑」行
     * → v628 聊天报错自动重试（chat-error-auto-retry.md（git 历史）；原编 v627，合入前整线为已进 main 的 #703 v626 让位顺延）：会话出现供应商速率限制报错横幅（chat-error-banner 且 data-error-code="1302"）时，在「展开详情」左侧注入自动重试倒计时 chip（复刻宿主 secondary sm 视格、复用同页 Tailwind utility 不引入新颜色字面量，tabular-nums 防抖宽；点击 chip 取消本轮，被取消的横幅本体在场期间不再武装）；到点经 v625 两阶段发送把触发报错的原消息重新发送，报错不消失按所选间隔循环，滚动预算每会话每小时最多 10 次封顶；原文读回走 v521 只读 store 纪律（scope 取 pane 渲染桥属性、diagnostics topic+key 唯一匹配、最后一条 userInput(realUser) 行按 epilogueStart 截断；远端/引导行/带附件或引用 fail-closed 不发）；多窗口发送前 localStorage 认领互斥；与限额续跑互斥（同 sid 的 zuQarEntries sending 窗口内顺延）；⚙「ZCode 增强」分区第二项：开关 + 间隔下拉（1/3/5/10/15/30 分钟，缺省 1，zusage3.errRetry / zusage3.errRetryMin 纯渲染端偏好）；新进程级分片 05-chat-error-retry.js（顶层零副作用、setTimeout 自续约、观察器兼听 data-error-code 属性防宿主原地改写漏拍）；同迭代 UI 修正（用户截图实报）：设置行全局 order:2 只覆盖 checkbox、pair 无 order 规则停在标题左侧——.zu-err-pair 补 v436 zu-ac-pair 同款（order:2 + margin-left:auto 贴行右缘，pair 内 DOM 序=显示序），间隔下拉改在开关左侧并并入 .zu-ac-mode 选择器组（appearance:none 自绘箭头，同规则零新增字面量 UI 棘轮指纹不变），真机 fire E2E 同轮实证（合成横幅 62s 到点重发、running_after_fire=true、cerErr=0、终态自动清理还原缺省关）
     * → v631 自动核销保存 / 开关回执即时生效（12-05 用户实测：拨开开关后状态头滞后几秒才显「待命中」、参数卡锁着，截图正落在两班数据帧之间）：写动作成功回执带 applied（主进程返回的写入后全量配置，实测 v613 起的旧主进程也带），渲染端 arcSeedApplied 先做形状校验（enabled 布尔加五个有限数值键，缺一不种），再以不可变方式把 enabled / cfg 种进本实例缓存的额度视图（frozen、冷却、记录等引擎侧字段原样保留，绝不原地改共享帧），参数保存额外清空 configError（五键全量写且过校验，阈值与试运行两类损坏都已消除；只拨开关保留原 configError，v625 语义不变），随后立即重画状态头、参数锁与说明；旧主进程回执无 applied 或形状不对时保持原行为（等下一班数据帧）
     * → v632 自动核销已用阈值下限 10 改 1（12-05 用户拍板）：四层同值同步——界面校验 ARC_RANGES、输入框 min、主进程白名单 AUTO_RESET_CARD_KEYS（属冷文件 inject-main.cjs，完全退出重启前主进程仍按 10 拒绝 1~9）、引擎归一化 bad / clamp（quota-client 热换即生效）；0 仍属阈值损坏 fail-closed，绝不静默钳成 1%，默认 98 不变；规格 §2 范围行与用户指南同步
     * → v633 自动核销记录弹框三处可读性（12-05 用户要求）：时间含年（2026-12-05 17:49:44）；判定命中与核销成功的事件附目标卡——卡片数据无卡号，按到期时间指认（引擎日志条目新增 ce=选卡到期毫秒，hit 与 ok 都带）；说明标注额度窗口（引擎日志新增 w，恒 "5h"：本功能 reset_type 只用 FIVE_HOUR、周卡是非目标；渲染端 w 缺省按 5 小时额度、week 显周额度）；
     * → v634 自动核销三键默认值改为其实验配置（12-05 用户拍板）：已用阈值 98 改 1、距重置超过 120 改 20、卡到期少于 120 改 2（冷却 10 分与快查 60 秒不变）；只影响未写过配置的新用户与缺键回退，已保存的 config.json 不动；规格 §2 默认列同步
     * → v635 市场行情设置分区：行情设置从宿主 userConfig 搬到运行目录 market-config.json 后，⚙ 面板新增「市场行情」分区（data 组、资源与性能中心之后；远控页按 mobileMode 隐藏）；新进程级分片 05-market-settings.js（顶层零副作用、无定时器无监听）提供分区 HTML 与点击、change 委托及回填，09 分片面板级委托按 .zu-mkt 根认领（同资源中心模式）；配置与状态的事实源是运行目录 market-config.json 与 market-status.json，渲染端经主进程 market-config-get、set、reset 动作读写（动作名拼法走 pluginRequest 通道，requestHostAction 是 open-ext-view 专用白名单壳不经它；旧主进程动作不存在回 {ok:false,error:"unknown action: …"}，即提示「需要重启 ZCode 后才能在这里改行情设置」，写入同样给出该提示不静默失败）；控件与写入映射=总开关 market_enabled、侧栏入口 market_nav_enabled、芯片开关 market_chip_enabled、样式 market_chip_mode（fixed 或 compact 或 hidden）、涨跌配色 market_color_mode（cn 或 intl）、刷新间隔 market_refresh_base_seconds（30–120，非法回退不写）、四源逐源 market_providers 单源补丁（未准入 admission !== "APPROVED" 禁用并标「未准入」，绝不写准入字段）、MCP 第二道门 market_mcp_enabled、高级路由顺序 JSON 文本框 market_routes（渲染端先验 JSON 对象，主进程再校验）、恢复默认 market-config-reset（行内二次确认，不动凭据）；金十 Token 无输入框，状态行只显示已设置或未设置（凭据只由行情扩展读写）；数据链=分区激活与面板打开时 get 一次（2s 节流）+ 主进程文件变化推 {marketSettings}（00 分片 state 初值认 __zusagePluginState 缓存、01 分片 __zusagePluginUpdate 消费入 state.marketSettings 后调 05 分片 zuMktOnPush 跟进），操作反馈内联显示在本分区（成功 4s 后由下一次同步清掉、失败保留到下一次操作），状态行三种专提示：状态文件缺失或 statusAlive 为 false 显示「行情扩展未运行」、动作不存在显示「需重启」、corrupt 显示「配置损坏，下次保存自动重建」；引擎文案按状态文件 module.state 的真实取值（active / loading / disabled / unsupported）翻译；跨层用例 tests/market-settings-roundtrip.test.cjs（真生产方喂真消费方）锁住主进程、行情扩展、浮层三方接口；致谢卡新增 eacape/zcode-jin10-plugins（「市场行情中心」的移植来源，MIT，按零 npm 依赖重写）
     * → v636 四类统计卡模型图表与排行：按范围聚合、支持指标与维度切换、悬停和请求下钻；保留原字段及统计口径，焦点交互期间暂存刷新。
     * → v637 速度图拆卸窗重入门禁（Usage Inspector 3.0 A0 新立）：v636 的窗口 blur 过滤（e.target===window，键盘 tooltip 支持的正确意图）移除了旧链「拆卸 blur→tipBoundaryHide→hideTip→tipFor 置空」对 focusout 重入的意外拦截——innerHTML 拆卸移除聚焦柱时其 blur/focusout 先于节点脱离同步派发（探针实证 target 仍 tip.contains=true），06 的 focusout→zuSpeedChartPick(-1) 重入 drawTip 再设 innerHTML 抛 NotFoundError，v232 键盘切卡信息卡丢失（overlay-pill-theme 基线 2 红）。修复=drawTip 拆卸窗置 tip.__zuInnerSwap 门禁、zuSpeedChartPick 拆卸中丢弃收卡重建（焦点归还链经 focusin 重新对齐悬停段，终态一致）；同批建立 specs/stat-inspector-3.md（对 stat-tooltip-visual-hierarchy §2/§3、stat-kpi-differentiation §2/§3、stat-tooltip-responsive §4、stat-model-chart-migration 图表自动展开/900 宽条款做显式 supersedes）与 ui-lab 生成物同步（v636 未重生成）。
     * → v638 Usage Inspector 3.0 A1（specs/stat-inspector-3.md 新立，A0 已随 v637 入库）：四类统计卡四行 KPI 布局重构为紧凑 Inspector——核心摘要 .zu-ins-core（总量主数值 + 输入/输出/均速/估价同行键值，长度分桶 turnVBkt 沿用、构成条门控不变）、元信息行 .zu-ins-meta（缓存/思考/规模段 + 范围说明 + 「更多统计」开关，段数组连接消灭悬挂分隔符）、扩展区 .zu-ins-ext（用量/性能/费用/请求四组键值，只消费快照字段零查询，重查询给「在详情查看」指引）、分析壳 .zu-ana（明细/排行/趋势分段 + 全部项目 Projects/Models/Trend 三入口与 Models 明细|排行二态）；T22 首次打开零图表查询（chart 分片只在 rank/trend/modelrank 视图进 DOM，statChartShell/statTrendLinks/statScaleNote 退役）；宽度按分析面取值（概览 540/600/600/760，趋势宽档 680/760/820/900，不再「有图表能力一律 900」）；偏好 zusage3.statAna 按卡类存视图/指标/拆分（无身份），compact 恒明细；D03 截断文案改「展开已加载 N 项」+「在详情查看全部」（不冒充已载全量）；重试/错误行单一来源 statExtGroups；挤杀优先级配合 inject-main v639（chart 档可被挤杀、显式查询保护）
     * → v639 A2 调度优先级（inject-main.cjs）：usage-detail 每窗并发到上限时受害者优先取在途 chart 档（__zuUdChart=view==="chart"），显式详情/筛选/翻页不再被图表查询挤杀；全显式/全 chart 维持最早优先；回归 tests/inject-usage-detail.test.cjs 优先级用例（冷文件，完全重启生效）
     * → v640 A2 图表 DPR 与宿主字体（05-usage-chart-view.js）：backing store=CSS rect×devicePixelRatio（上限 2，取不到 rect 时按现有 backing 尺寸=dpr1 语义），ctx.setTransform 后全部绘制与命中走 CSS 逻辑像素（statChartActivate/statChartPointer 不再乘 device 尺寸比）；轴线/刻度字体取宿主计算样式（canvas font-size=calc(var(--ui-font-size,14px)−3px)，字族继承宿主栈），废止固定 11px sans-serif
     * → v641 A2 图表选中态：点击画布先选桶（携带命中桶真实半开区间）、点击排行先选组（重复点击取消；「其他」不可选）——chips 行（时段/分组+清除+显式「查看请求」）组合筛选下钻 statChartDrillPicked（真实 scope+桶区间+组身份白名单字段），不再点击即钻；Esc 分层插入 06 keydown 链（statChartEscSelect 清选中先于档位说明/费用/关卡）；选中高亮走既有 highlight 机制粘滞回退；pick 路径一律非强制渲染（焦点/选区在图表内时挂 needsRender）
     * → v642 A3 指标与来源拆分：图表 split 加 source（后端 sourceKey，NULL=unknown，不归并 main_turn——历史归属迁移未授权）；指标加 input/output/cache_read/cache_write/reasoning/bare_input（消费后端 inputKnown/cacheReadKnown/cacheWriteKnown/reasoningKnown 独立标志，不复用 tokensKnown）与 cache_hit（比率非可加不堆叠不占比）；快捷按钮+「更多指标」下拉（data-zu-chart-metric-select 走 change 委托，选中组随拆分切换丢弃）；source 可用性按行字段探测（旧帧无 sourceKey 不可用不显假按钮）；后端同行新增请求行 agent 字段与 source 筛选（zusage.py 侧，tests/test_inspector_metrics.py）
     * → v643 对抗评审修复（两路独立 review，findings 全清；含 v642.2/v642.3 过渡标记）：v640.1 DPR 回归钉（05:残旧 var w=canvas.width 重复声明以物理像素胜出——dpr>1 布局双倍裁右半柱，删）；source 下钻三级断链（dialog 白名单/norm/buildRequest/core 缓存键/chips 显示/inject dispatcher 全链接通；Python unknown 桶聚合含空串、下钻双匹配 IS NULL OR ''）；statInspectorActivate 键盘死区（手势中断悬挂槽位吞键盘激活——吞时清槽+合成 click 直达）；compact/非图表环境 rank/trend Tab 与全部项目 modelrank 子 Tab 收敛（假按钮）；「更多指标」下拉纯聚焦短路（不清组选中）；busy 挤杀独立文案；paint grouped 复用（高亮/主题重绘不重算聚合）；失效指纹并入快照 pricingRev（牌价 synced_at+fx.at，spec §5 落实）；costPerMillion 分子分母同集合（exact+fuzzy，default 兜底价两侧不入）；overview 派生键接详情中心总览页消费（G2 field→UI 可达）；DPR>1 回归测试钉
     * → v644 事件归约器（原 v636 与 #710 图表线撞号，合并顺延）接入实时速度（specs/raxbox-foundation.md §3.4，RaxBox Foundation Phase II S05）：新进程级分片 05-event-reducer-core.js（纯归约器：envelope fail-closed、epoch 由可信生命周期事件激活、event_id/seq 去重、终态粘滞、gap 标记、有界状态 1024 turn/4096 seen、订阅退订与 dispose）与 05-event-reducer-wire.js（旁路 tap：store 快照流经自有 tracker 派生最小 metadata 事件——仅计数与身份、无正文——喂归约器；每 store 至多一条、幂等、detachAll 释放）；08 分片绑定 store 后 ensure 一条 wire（幂等），主 chip 生成中速率在 zusage3.evSpeed（localStorage，⚙ UI 开关随 S07 功能模块化落位）opt-in 时改读归约器 liveRateFor（归约器无实时速率时 stats 逐字节走 legacy tracker 直读——legacy 语义零改动，消费切换只发生在 opt-in 用户的真实格面）；归约器速率窗与 tracker 同口径（≥200ms 跨度、末样本 ≤2s 新），回填样本不进速率窗（无尖峰无通知）
     * → v645 事件归约器 ⚙ 开关与功能生命周期（RaxBox Foundation Phase II S07，specs/raxbox-foundation.md §3.6）：「ZCode 增强」分区新增「事件归约器实时速度」开关行（.zu-ev-speed，默认关；09 分片回填读 localStorage zusage3.evSpeed 与 wire optIn 同一解析、损坏 JSON 安全回 false），点击写偏好并即刻生效——关闭经 ZUsageEventReducerWire.detachAll() 全量回收（订阅+tapTracker/reducer 双 dispose），开启由下次 store 绑定自动挂载（与 wire 生效模型一致）；存储不可写时静默回弹由回填纠正；无 ZUsageEventReducerWire 分片的切片沙箱全部 typeof 守卫跳过；真机视觉验收待部署授权批（本轮不部署），功能语义由切片/静态钉测试锁定
     * → v646 智能伙伴 Pixel Companion 4.0 Beta 重构（specs/pc4-*.md 五册；工作包第三轮 Review 冻结方案，GOAL 无人值守交付）：V2 单一权威删除 V1 行为链（X01-X14，pc4-goal-work/DELETE_PLAN.md 回填）——删 05-pet-behavior-core/runtime 两分片与 src/pet/08-behavior-config.cjs、09-behavior-store.cjs、10-behavior-service.cjs 旧分片，新增 src/pet/{08-companion-config,09-companion-store,10-companion-coordinator,16-corpus-data} 与 overlay 侧 {companion-core,companion-runtime,companion-stage,corpus-data,dialogue,semantics,env-fx,ui-companion,lab-ui} 九分片；608 条原创双语台词唯一源 docs/pc4/corpus.json 经 scripts/build_corpus.py 生成双端数据片（构建期配额/去重/长度红线门+--check 逐字节）；行为=正交状态纯核心+应用级授予单权威（grant 租约 2s/分类冷却/DND 23:00-06:00 冻结夜窗/优先级仲裁/丢 ack 保守锁），零新增每宠定时器、时间随机全注入；配置唯一权威 companion-config-v2.json（CAS/原子写/0600/一次性 V1 迁移 marker 幂等，Beta 升级重置：城市与权限需重新设置）；天气删 IP 全链改单一手动城市（open-meteo 双域白名单/单飞/退避/撤权即停，环境 Canvas 层预算 30/15fps·粒子 24/64·DPR≤2·backing≤2M·reduced-motion 恒静态）；聊天删自动 AI（本地恒可用走唯一语料，AI 显式发送+每日预算，历史改内存态重启清空）；四区设置中心（伙伴/陪伴/环境/实验室）+互动实验室隔离沙盒+D5 右键菜单；**需完全退出 ZCode 重启生效（inject-main.cjs 冷文件）；首次 V2 启动会一次性迁移并重置 Beta 设置**；对抗审查三轮+旧会话验证线复核收口（pc4-goal-work/evidence/FINAL-EVIDENCE.md），真机隔离实例实证（走查覆盖面/实验室隔离 fetch=0/CPU 空闲 p95 较基线 -4.8pp/暂停翻转/说句话；grant 出泡系 factSay 旁路、grant 主链当时在合并形态 deny-all，主链接线收口见 fix/pc4-wiring-closeout（v650））
     * → v647 统计详情导出列补全（F-A 锁回归修复）：overview 实跑键 cacheHit/reasoningShare/avgTokensPerRequest/avgInputPerRequest/avgOutputPerRequest（Inspector 3.0 A3 派生键——键已入信封与总览弹框但导出列漏配，「overview 实跑键都有列承载」红）与 costPerRequest/costPerMillion（t=cost 随费用开关剥离；costPerMillion 注明已计价集合口径）补列；percentiles 补 p10Tps/p10Ttft/p10Dur（Inspector 3.0 A4 慢端/长尾，n<20 省键→空串与 p50/p95 同语义）；tests/overlay-usage-detail-export F-A 锁在干净 fork/main 复现（PR #720 合并后 main 预存红）
     * → v649 会话资源中心（Phase 2 唤起与绑定，specs/session-assets-invoke.md；开关 session_assets_enabled 缺省关）：新进程级分片 05-session-assets-menu.js 在项目菜单（Worktrees 项之后、编辑项目之前）与任务右键菜单（「前往配置」之后，按分组视图分组内的行没有「查看调用轨迹」的形态也认）注入「查看项目资源 / 查看会话资源」，身份取被右键的行（项目取 section 属性、任务取行键：普通行按最后一个冒号切）并在注入时定格到注入项，经主桥 assets-open 发起、按回执与 DOM 实例 id 复核绑定；能力门三值任一为假即不注入、关闭零足迹、运行中关闭即移除已打开菜单里的入口。主桥冷接线 assets-open（形状校验、受信窗口两道计数、同批与同窗归并、原子落盘、有界等待应答、启动清理四族文件）、状态帧 sessionAssets 与热更节拍上的能力帧刷新点；扩展进程挂载模块 extension-assets.cjs（app 作用域单视图 + 实例绑定握手、原生 sessions 门面权威校验、worker 惰性启停）与最小视图页 extension-view-assets.js
     * → v650 PC4 接线收口修复批（九项，分支 fix/pc4-wiring-closeout）：①chat 白名单剥传输键；②grant meta+平铺事件+presNum 回退；③weather-cancel consent；④pc4-sleep+config.changed 消费；⑤env-fx view/scope 喂入（mascot 接线：scope 读 pc4View effectScope，view=低频 weather-get 快照缓存——consent 门内、到期前/失败后 60s 节流，撤权/清城/换城即弃，过期如实喂 null，资格判定归 env-fx）；⑥env-fx 降级三闸（degraded/恒静态的一切补帧走静态路径 dt=0 不推进粒子；update changed 改逐键值比较、昼夜桶并进比较；longStreak 只随真实动态帧清零）；⑦冷却基类映射；⑧裸词别名摘除；⑨FATAL 埋点摘除；同批 scene Token 金样恢复（颜色 29+PC4 场景 11=40 项逐项锁定，wraps 宿主校验适配显式 null）与 v646 实证措辞诚实化（grant 出泡改注 factSay 旁路）
     * → v652 设置底栏「联系我」升级「联系与支持」双码弹窗（specs/contact-support.md；编 v652：v648~v651 让位并行在途批次，按合入顺序顺延留空）：同一弹窗并排「联系我 / 微信扫码 · 交流与建议」与「打赏我 / 微信扫码 · 请作者喝杯咖啡」两张 196px 透明底艺术码（深浅主题各自内嵌 PNG，新分片 05-contact-support-assets.js 六张 data URI、SHA-256 契约钉 tests/test_contact_qr_assets.py），取代 v342 的维护者图床 http 直链（域名见 specs/contact-support.md 移除记录）——弹窗从此纯本地零联网，⚙「关于数据」联网边界声明同步改写；单视图无放大态无保存链（用户 12-06 拍板：普通态即可扫，196px 直出点击即关不做二级视图，致谢区文案一并去除）；艺术码加载失败自动降级同类型标准码一次、标准码再失败给占位与重试（不循环、不跨卡替换，live region 播报）；Esc/遮罩/✕ 沿用 openMpShell 壳协议（本轮未改壳）；Tab 焦点循环（捕获相）、打开聚焦关闭钮、关闭经 mpWaiters 还焦入口；主题换装包装 mpModalThemeSync 追加执行——艺术码重取当前主题资源、gen 递增作废旧回调，保持标准码选择；异步 load/error 回调一律 gen × cardAttempt × isConnected 三重核验；窄可用宽度（≤460px 视口）自动单列、短屏靠壳 max-height 内滚；颜色全走语义 Token（GOLD_FORMS 登记 c-success #3ccf9a / c-warning #e0ae76 两条强调色形态——与二维码主题色同族，浅色主题随宿主变量翻转）、图标经 ZU_ICONS 新增 chat/coffee 两个线性名、无新增 svg 字面量与裸色指纹；测试：overlay-settings 联系段重写 + overlay-contact-support 交互套件 + test_contact_qr_assets 资产完整性（拼接分片计数 88，随基线批次顺延以 test_plugin_package.py 为准）
     * → v653 聊天报错重试 chip 点击语义改「立即重试」（用户实报：chip 文案「重试 m:ss」被当成点了就重发，实际点击=取消本轮、按钮消失零动作）：点击改走 zuCerFire 全套门控（滚动预算/草稿非空不覆盖/生成中顺延/认领互斥/v625 两阶段发送全保留）即时重发原文，条目与 chip 保留按所选间隔续跑下一轮，发送在途点击忽略；停止自动重试改走宿主「关闭错误提示」（横幅消失条目即清理）或 ⚙ 开关，取消表改为仅记录放弃路径（预算耗尽/原文取不回/会话已换，认领失败仍不记表）；chip aria-label 与 ⚙ 说明文案同步
     * → v654 限额续跑的已发送标记落盘（每日巡检 WDA-107）：lastFire 此前只在进程内——页面重载、热重注入（每次部署浮层都会发生）、客户端重启后清零，同一张已到点的横幅或库里仍列出的中断会在新代以 attempts=0 立即重新武装，额度数据缺席 / 全 stale 时按宿主横幅时刻放行，每次重载多发一条「继续」，§4「同一重置时刻至多每 30 分钟一条」被打破。现在发送成功时另存 localStorage zusage3.autoResumeFire（{sid: 发送时刻}，只存仍在冷却期内的会话、最近 ≤16 条），zuQarBoot 在首扫与对账之前读回（只认合法 sid 与有限数值；形状不对整份丢弃并清键；超出当前时刻的按当前时刻计，冷却从现在起算）：冷却与 tooltip「已发送」行跨热重载 / 重注入 / 重启成立，冷却期满照常恢复武装。回归锁 tests/overlay-quota-auto-resume.test.cjs 三例（横幅路径 / 对账路径跨重载、标记形状与读回规则）；未修代码上三例全红。v636–v653 已被主线占用（#719、#720、#727、#728、#745），本条按合入顺序顺延
     * → v655 英文界面三处动态拼接文案改用半角括号与分隔符（每日巡检 D-01）：行情设置分区的「保存失败：取值不合法」键名清单与状态行的引擎原因（05-market-settings.js），以及自动核销记录弹框「事件附目标卡」的英文分支（09 分片），此前写死全角括号与顿号，与静态 L() 文案的英文半角不一致；现在括号与分隔符经 L() 随语言取（中文不变），规格 specs/market-settings-panel.md §4 同步。回归锁 tests/overlay-market-settings.test.cjs（英文键名清单与引擎原因、中文照旧）与 tests/overlay-quota-auto-reset-settings.test.cjs（v633 事件附目标卡的中英文括号写法——此前这条输出没有任何用例覆盖）；未修代码上两例红在英文全角括号
     * → v656 自动核销三条件规则（主动出击＋窗口末尾收割＋临期兜底；编 v656：v654、v655 已由每日巡检批次合入，按合入顺序顺延）：一张卡换回的额度等于核销那一刻的已用百分比（官方 FAQ：用卡后重置周期从使用时刻重新起算；服务端 /use 总是核销最早到期的一张，依据宿主重置弹窗规格），旧规则「卡临期且已用达标即核销」只保卡不作废、核销时刻落在窗口哪个相位全凭运气（回放模拟单张卡均值约 50%）。判定函数 evaluateAutoReset 改为三条任一满足即核销：used＝已用达到 min_used_percent 立即核销、不看卡还有多久到期（被限流即刻解锁）；end＝最早到期的卡进入盯盘窗口（剩余小于 max_card_expire_min）且距自然重置不超过 3 分钟（AUTO_END_MS，本窗已用是峰值，旧窗口反正要结束，没有机会成本）；deadline＝卡只剩不到 30 分钟（AUTO_DEADLINE_MS），不再等高水位；end 与 deadline 都要求已用不低于 1%（AUTO_MIN_GAIN_PERCENT）。decision 新增 via（used/end/deadline），记录弹框的判定命中与核销成功行显示命中了哪条规则。min_used_percent 语义变为主动核销门槛：下限 1 改 50（界面校验、输入框 min、主进程白名单 AUTO_RESET_CARD_KEYS、引擎归一化四层同值；存量低值配置按阈值损坏 fail-closed 暂停并在面板提示，改到 50~100 保存即恢复；inject-main.cjs 属冷文件，重启前旧主进程仍放行 1~49，由引擎兜底）、默认 95；max_card_expire_min 默认 2 改 720（两张同刻到期的卡各吃到一个窗口末尾）。回放模拟（判定函数逐分钟重放、均匀消耗 10/20/40 % 每小时、不含网络故障）：单张卡均值 25/50/75→50/95/98，两张同刻到期合计 27/54/82→99/191/193，作废率全 0。提频 autoHighWaterPollMs 新增 resetsAt 入参：接近主动阈值（已用不低于阈值减 8）、收割与兜底窗口前 10 分钟（AUTO_POLL_LEAD_MS）转入快查，其余时间走套餐窗稳态节奏。同批找回只存在于运行目录的未入库改动（12-05/06 夜间主工作树被 reset 清掉，仓库无提交无 stash）：「距重置超过」参数整键移除（引擎改判 reset_passed 硬守卫、主进程白名单收窄 5 键、存量 min_reset_remain_min 随参数保存清掉；写动作改走 updateConfig 顶层 changes 整键替换——runtime_lock.update_config 的 merge 是一层合并，delete 掉的旧键经 merge 落不到磁盘，存量 dry_run 的「点保存恢复」此前实际恢复不了（12-06 真机实测），补经真实 runtime_lock.py 写临时目录的落盘用例；写动作的解释器改走统一解析器 pythonArgv()——此前直读 config 的 python_path，该值过期或托管资源轮换后保存一直失败）、「已用阈值」更名「已用额度」并隐藏 number 输入 spinner、首次拨开关回执只带 enabled 时沿用视图既有 cfg 即时种入、保存与开关动作 unknown 改显重启指引、参数卡贴齐标题行一行排布（网格间距 10、输入框 48、按钮内边距 10、去标签 5em 定宽）、设置面板 920×720→1104×1036、说明与排序卡详情宽度帽 72ch/88ch→100%、行分割线选择器 label+label→label~label、记录弹框 600→720、开发者「悬浮窗常驻」行挪到通用分区末位；未找回：宠物中心 V1 行为气泡行数放宽、睡觉动作置灰、旧互动设置行布局（main 已被 PC4 V2 整体重写，原代码不存在）。测试：quota-auto-reset 规则边界与提频集成重写＋界面文案同值锁、inject-auto-reset-prefs 白名单范围与解析器取解释器、overlay-quota-auto-reset-settings 四参数与新文案、overlay-pill-theme 面板尺寸公式；找回的面板样式整串锁（overlay-settings-center-v2、overlay-quota-auto-reset-settings、overlay-settings）
     * → v657 限额恢复自动续跑：重置卡核销后的早发（窗口见证；2026-12-06 真机事故修复；编 v657：v653~v656 已被先合批次占用，按合入顺序顺延）：自动核销用掉 5 小时重置卡后，额度源的 fiveHour 窗口不再带会话记录的重置时刻——刚核销 {percent:0, resetsAt:null}（无活动窗），恢复使用后换成约 5 小时后的新窗——按重置时刻匹配窗口的早发确认恒判无匹配、不早发，四个被 1308 中断的会话无一续跑、干等到原始重置时刻。05 分片开关开着时每拍把各额度源当前的 fiveHour 窗口重置时刻记进见证表 zuQarSeen（同一窗口只记一次；只看形状不看新鲜度，是身份证据不是恢复证据；落 localStorage zusage3.autoResumeSeen，保留 6 小时、每源至多 4 个窗口，重注入读回、多窗口写前并回），不等中断会话武装——自动核销可能在撞限额后十几秒内用掉重置卡；zuQarQuotaRecovered 的早发路径对见证过同窗窗口的源认带外窗口（被撤或整窗前移）且已用 ≤90% 为恢复，仍受 fresh+ok 与 AND 约束；到点路径与没见证过的源照旧不计（别家账号的空窗不构成恢复依据）。
     * → v658 右键无授权补指路（P3 移交收口；2026-12-06）：denied 提示不再只说原因，给出路径——打开资源中心，在遮罩上点「去授权」；编 v658：v657 已由限额续跑批次占用，按合入顺序顺延
     * → v660 ⚙ 设置新增「资源中心」开关（用户规格：ZCode 增强区、自定义项目图标之后）：session_assets_enabled 由此写入 config.json，数秒内生效（开启方向等扩展轮询拍，至多约 10 秒）；编 v660：v659 已由并行在途构建占用（未上树），按合入顺序顺延
     * → v661 行情芯片改浮层自绘（用户实报：悬停行情芯片气泡「放上去没多久就消失」；2026-12-07 真机 CDP 探针定案：宿主插槽 tooltip 走 Radix，任意 scroll 事件即全局关闭，流式输出期间聊天时间线 ~120ms 连续自动滚动，气泡 OPEN→165ms 内 CLOSE，指针未离触发器、触发器零 DOM 变动，流式停止时宿主自有控件气泡对照稳定存活——纯属宿主级 tooltip 缺陷，插件侧无法从插槽通道修复；编 v661：v658~v660 已被夜间合并批次占用，按合入顺序顺延）：芯片载荷不再经 ctx.slots.update 下发（扩展侧 buildChipText 产物改随 market-status.json 新增 chip 字段 {text,tooltip,mode,at} 落盘，同内容零写放大，marketSettings 帧整包携带到浮层），11 分片新增 syncMarketChip/restoreMarketChip（工具行 trailing 容器、模型选择触发按钮之前挂 .zu-mkt-chip，React 兄弟区重建后随既有三处对账点兜回；hidden/关开关/无载荷/无锚点摘除），01 分片新增 .zusage-mkt-tip 悬停详情卡（rstTip 同款体级共享元素配方：签名幂等、主题随 dark 类翻转、上方定位越界回落、zuChipHoverArm 悬停门槛＋220ms 延迟收起、卡内悬停保活）——生命周期完全自管，滚动不再收卡；点击芯片经 requestHostAction open-ext-view viewId=market 打开行情视图（主桥与扩展宿主 viewId 白名单各放行 market，extension-main processOpenRequestFile 增 market 分支 ctx.views.open，与 open-market 命令/sidePane 入口同效）；清单 composer.status 的 market-chip 声明保留（向后兼容与未来回退位），扩展不再写该插槽。样式：06 分片 .zu-mkt-chip 视格对齐重置卡徽标（1.75rem 高、hover 视格、字体链、tabular-nums、256px 截断、data-zusage-light 浅色标记）。回归：tests/extension-market.test.cjs 芯片用例改载荷断言（插槽静默）、tests/overlay-market-chip.test.cjs 新增（注入/兜回/三态/卡片签名/滚动不收/点击通道）。
     * → v662 统计卡扩展区重构：「更多统计」按钮与折叠逻辑移除、4 列 KPI 瓦片栅格常驻渲染（12-07 用户四轮迭代定案：默认展开→表格→三列→瓦片样张→去按钮/折叠但数据常驻；重查询指标保留「在详情查看」指引瓦片，统计详情弹框入口不变；编 v662：v658/v660/v661 已由右键补指路、资源中心开关、行情芯片批次上树占用，v659 留空给并行在途构建，按合入顺序顺延）：statInspectorMeta 去内嵌开关（元信息行只承载缓存命中/思考/规模段/范围说明），statExtGroups 产 4 列瓦片栅格（zu-ext-grid：标签上 -2 标签色、数值下 +1 600 等宽，四组按序拍平、组名与表头取消，窄档/tiny 与 ≤375px 降 2 列，zu-ins-ext 容器无 hidden 常驻），insExtRow 产瓦片、insDetailRow 产指引瓦片（data-zu-detail 委托 closest 命中）、insToolsRow 产工具调用瓦片、重试/错误瓦片由 statExtGroups 内联产出；标签改短「平均 Token/次」「平均费用/次」；「累计请求耗时」去沙漏图标、口径 title 移瓦片根；statExtOpen/statExtIsOpen/statInspectorExt 与 statInspectorActivate 的 data-zu-ins-more 分支、.zu-ins-more 样式随折叠逻辑退役。本条含 v661.2~v661.4 过渡标记。回归锁：四卡 layout/density/visual-hierarchy/kpi-differentiation/stat-sort/project-tip/tooltip-span/stat-responsive（gkv 选择器退役、媒体段瓦片降列）/cost-tip（空表锚类改 zu-model-rank）/usage-chart-core（抽取边界锚）/market-chip·notes·substat·subagent-row（版本钉随批顺延 v662）
     * → v663 每日巡检修复批（Windows 每日巡检 WDA-117 / WDA-118，2026-12-07）：①行情芯片详情卡 .zusage-mkt-tip 接进 dispose 清理链——v661 建了体级共享卡却漏了 cleanupRateTip，dispose 后文档里留 1 个插件节点（overlay-lifecycle「dispose leaves nothing behind」与 overlay-panel-detach「dispose 后文档里没有面板节点」两例在主线确定性红，全平台）；②build_overlay 的 VERSION 台账折叠由「正则不中即静默跳过」改为报错——#759 在台账块注释末尾残留一行合并冲突标记，折叠静默失效，产物的 VERSION 声明失去同行台账注释（发版前「VERSION 代际检查」必红），标记行随本批删除；回归锁 tests/overlay-notes 的 cleanupRateTip 清理链（行为锁在 overlay-lifecycle 两例与 overlay-panel-detach 一例）与 tests/test_plugin_package 折叠失败用例；notes / substat / subagent-row 三处代际钉与 market-chip 版本钉随批顺延；编 v663：主线 v662 之后的下一个空位（#756 预留 v668），并行在途批次撞号时按合入顺序顺延
     * → v664 统计卡表体内滚帽提至窗口档（12-07 用户规格「不超过窗口高度不出滚动条」）：v331 项目卡特例推广到全部统计卡变体——07 分片五变体共享的 .tbody 规则加 max-height:calc(100vh - 36px)!important 压过 06 基础规则的 60vh 帽，上限=根帽 100vh-24 扣根纵向可达 chrome（上边框1+上内距10+下边框1，合计 36px；下内距10 在 overflow 裁切窗 padding box 内不占预算），内容不超窗完整展示（无内滚）、页脚可达，超窗仍由根 max-height 封顶转表体内滚；项目卡旧字面规则退役。回归：tests/overlay-project-tip.test.cjs 源码契约锁改钉共享规则，tests/overlay-stat-visual-hierarchy.test.cjs 新增渲染级行为锁（逐变体断言 .tbody 规则带帽）并重钉 tools 样式指纹。同批原拟的另一笔「更多统计」展开向上生长未带入：#758（v662）已移除「更多统计」按钮与折叠，该开关分支在 main 上不存在
     * → v669 行情默认源开启 + 金十自备 Token 门（2026-12-07 维护者决定）：①已准入数据源默认开启——新浪/腾讯/东财在主进程桥与扩展归一化里默认 enabled:true（文件显式值覆盖默认，手动关过的不动；总开关仍默认关），服务层第三道同意门放宽为「缺记录的 APPROVED 源放行」（默认开启不经显式开关；显式开启照旧写记录，有记录仍须与当前登记一致，准入改判 fail-closed 语义不变），设置投影 reconfirm 只认「记录与登记不符」；②金十改用户自备 Token 模式准入——登记表 APPROVED+needsCredential（manifest 自述同步），登记门加 credentialGet（无 Token 不登记、不进路由链），setCredential 按指纹变化即刻重建登记表（设 Token 入册、清 Token 出册），扩展 admissionOf 无 Token 降回 BLOCKED（状态文件与面板一致），主进程同意镜像 jin10→APPROVED；③⚙ 面板金十行内凭据（样式同行情扩展设置页）：粘贴 Token（密码框，只写不读）＋保存＋清除，写路径=主进程 market-credential-write→运行目录 market-credential-request.json（0600，Token 只在此短暂落盘、扩展消费即删）→行情扩展执行凭据落盘事务（D26/D07′ 不变）并回 market-credential-ack.json→主进程按 id 匹配、有界等待 5 秒回面板，成功清空输入、失败保留草稿，凭据状态以状态文件 credentialSet 为唯一事实源（面板徽标「未设置 Token」/视图 ✓ 两边一致）；「如何申请 Token ↗」openExternal 开 https://mcp.jin10.com/app/，未设 Token 徽标「未准入」改「未设置 Token」，脚注随改；④删除 AI 查行情（只读 MCP）第二道门（ADR D34，维护者决定）：`market_mcp_enabled` 键与 `mcp.set_enabled` 动作删除（主进程/扩展白名单收口，存量键读取方忽略、写回原样保留），网关 mcp 角色权限矩阵去掉 disabled 分支，只读行情工具此后只由宿主 .mcp.json 门与行情总开关控制，面板与视图的开关行随之移除；规格 market-settings-panel / market-data-contract §6 / market-architecture D27+D32+D33+D34 同步；编 v669：主线落库 v664（#756 中间态曾标 v668），取其后空位，并行在途批次撞号时按合入顺序顺延
     * → v670 渲染性能体检入账 + #768 合并后审查修复批（2026-12-07）：#768 原样合入时 5 个分片改动未升号未记账，本批补账并落四路独立审查结论——①05-diag-perf 体检卡（v669 期 #768 引入，v670 补账）：无帧样本判 nodata 不谎报 ok、copySummary 回执按 clipboard.writeText 真实写入结果（rejected→false，09 分片两头接 Promise）、删恒为 0 的 jumps 指标、arm/onChatView 带 09 分片实例属主令牌、12 分片 dispose 改走 cancelIfOwner（单页多实例 dispose 不再互掐采样）；②06 设置页关闭钩子、09「性能体检」行与 12 dispose 接线补 v670 注记；③scripts/perf_cdp_probe.cjs 可信主帧校验真正接线（executionContextCreated + Page.getFrameTree 选可信主帧 contextId，逐目标按 __zusageGen/__zusageDiag 标记锁定插件主帧，非插件页面一律不采样不跑 rAF）、probe_host_compat --live 结果带 target 标识、test_launchd_watcher 三处 POSIX-only 语法加平台门控（pwd/geteuid//tmp 在 Windows 由 ERROR 转 skip 或平台无关写法）、overlay-perf-diag 测试补 stop() 资源清理断言；④patch_install watcher 审查修复：schtasks 卸载失败如实上报（任务仍存在时返回 False，不再伪装成功）、ensure/doctor 按任务实存而非仅 sig 工件（三平台存活探针 schtasks_task_exists/launchd_watcher_alive/systemd_watcher_alive，探针不可用回退工件判据，用户手动删任务后 SessionStart 能重注册、体检不再假报已就绪）、systemd Environment 去掉与 _systemd_quote 叠加的双重 % 转义、launchd plist 测试的 posix 分支显式 skipUnless 留痕；watch-heal CLI 恒退出 0 的既有契约经复核保留（计划任务上次结果保持 0x0，失败经状态文件与 /zusage-doctor 呈现）；编 v670：主线 v669 之后下一个空位，并行在途批次撞号时按合入顺序顺延
     * → v671 宠物环境预览轮播与七类观感重做（2026-12-07）：05-pet-env-fx 绘制与粒子构建抽分片级共享核心（pc4EnvFx*，正式层与设置面板预览同一套代码；tMs 由 paint 传入、替身 ctx 无 closePath/fillRect/translate/rotate 的退化路径保留）；七类天气与昼夜摆件观感重做——雨双层圆帽线+落地溅弧、雪远近层+近层星芒、雷伪随机窗闪（分叉+局部光晕不闪全屏）、四边霜环+菱形晶粒、三条渐隐雾带（动态帧极慢漂、静态帧定相位）、下半区细波纹+上升气泡、弧形流线+自转叶，太阳改双层微光晕+八向光芒、月亮改月牙+双星；05-pet-env-ui 昼夜开关下加预览轮播（8 场景 2.8s 自动轮播、chip 点选固定/再点恢复、rAF 自管 ≤30fps 不占 PC4_ENV_FX_SLOT、hidden/面板隐藏停画保活、reduced-motion 静态帧轮播、粒子预算沿用 local 档 24）；05-pet-config-core 与 src/pet/08-companion-config 冻结默认 environment.dayNight true→false（渲染端/主进程两镜像+两测试镜像同步；存量显式 true 不追溯）；06 经典伙伴卡补容器 padding 12px 与下间距 12px（撤 zu-mascot-roster-grid 与 zu-mascot-presets 两处旧自补 padding，旧设置面板同款样式一并归位）
     * → v672 速度格子代理面取 t/s 档位色（2026-12-07 用户规格「速度 chip 子的时候速度也取 t/s 速度颜色规则」）：zuBarSpeedView 子代理分支按合计估算速率的原始值套同一张 TPS_BANDS（cls 带档位类，无效值回退 dim 绝不判低速；与估算/完成态同表同口径），07 整条渲染、08 原地更新、11 精简 chip 三条消费链的 .zu-live 自动着色；刻意不写 band 字段——tooltip 左卡与统计卡胶囊按 v241/v242 定案保持子代理中性 dim 现状；v127「合计嵌在状态词里维持 dim」的前提随 v461 格面数值化失效；overlay-subrate 用例断言随规格更新（45.2 t/s 落 40–70 一般档）
     * → v673 768 号 PR 追审第二批：watcher 安全与焦点回归（2026-12-07，五路独立审查+五轮修复复审+19 项变异全收敛；670 号批（770 号 PR）已覆盖代际补账/探针接线/copySummary 回执/jumps/卸载报败/% 转义/static ratchet 源码契约，本批只落其未覆盖项）：①Linux 系统级 systemd unit（root 运行、无 User=）ExecStart 原指向用户可写的 RUNTIME/patch_install.py（安装器 chown_to_user 把 DATA_DIR 还给真实用户，用户级进程改写该文件、下次 asar 变化触发 PathChanged 即 root 无条件执行＝用户到 root 提权），改为原子镜像到 /usr/lib/raxbox/patch_install.py root 属主副本（选 /usr/lib：Debian 系 /usr/local/lib 出厂 root:staff 组可写、可整目录换，/usr/lib 恒 root:root；_ensure_root_owned_dir 收回预置目录属主并复核、S_ISDIR 拒软链、快路径须 dst 属主 root 且无组/其他写位否则落穿重写、源不可读 fail-closed 放弃注册、漂移随 ensure 刷新、卸载随单元清理）；②watcher 日志截断与追加打开改 O_NOFOLLOW + fd 系调用、归属改 fchown（原路径式 open/chown 可被 RUNTIME 内软链重定向——root 任意文件原地截断与 chown 提权原语，状态文件 chown 一并提前到 close 之前）；③watch_heal 状态写失败即 return 不进 install()（原 except 静默吞掉，冷却与退避门失效后自触发无限重打包；watch-heal CLI 恒退出 0 契约不变）；④launchctl bootstrap 与 legacy load 全败时回收 plist（原残留在盘、下次登录 RunAtLoad 静默激活与「注册失败」报告矛盾）；⑤macOS 通知 json.dumps ensure_ascii=False（原 \uXXXX 字面量被 osascript 打成乱码）；⑥09 分片 ⚙ 面板打开恢复「当前导航项聚焦、无则关闭钮」（768 号 PR 重写时误删 activeNav.focus，键盘开面板焦点留在面板外、面板内 Esc 失效）；⑦哨兵零泄漏钉真实 zuRcScrub 行为（原同名用例正则与输入全在测试内自造）；⑧watcher 套件新增 staging 幂等/漂移/fail-closed、预置软链与 FIFO 拔除、root 严格快路径正反钉、属主收回 fail-closed、软链截断不穿透、状态写门、launchd 残留回收与 argv 序列等行为锁（POSIX 门控随批）；编 v673：主线 v672（771 号批）之后下一个空位，本批两度被并行批次抢先占号（v671/v672），按合入顺序顺延
     * → v674 行情芯片方向三角 + 资产短名单字（2026-12-07 用户规格，参考 jin10-market 芯片「金 3,669.70 ▲0.25%」）：涨跌幅前加实心三角 ▲/▼ 表达方向并取代正负号（▲0.25% / ▼0.24%，0.00% 无三角原样；正负号信息由三角承载），11 分片渲染按首个带符号百分比段拆出改写；扩展侧芯片短名「黄金」→「金」、白银/铂金/钯金→「银/铂/钯」（ASSET_LABELS.short，同时供 AI 解读草稿使用）。同批曾按用户先用需求实装涨跌着色（Token 包装语义色混 25% 文字色减淡）并真机验证，用户看过实机后改主意「去除涨跌颜色，现在看起来还是怪怪的」——着色整批移除（CSS 四规则、换向属性、Token 快照登记原路回退），方向只靠三角不靠颜色。回归：tests/overlay-market-chip.test.cjs 三角/回落断言。编 v674：本批开发期两度撞号（先误占 v670 被 #768 修复批占用、再顺延 v671 又被 #771/#772 watcher 与宠物批落库占用），二次 rebase 按合入顺序顺延 v674
     * → v675 模型明细重构为 Magpie 风格排行列表（用户规格；2026-12-07）：四张统计卡（本轮/会话累计/今日合计/项目累计）共用 statModelRank 三层行组件——①标题行「模型排行 · N 个模型」+右侧排序控件（select 指标 Token/请求/均速/费用随 state.cost 门控 + ↓/↑ 方向按钮，单模型隐藏控件；「按用量排序」状态行与「模型分析/模型明细」标题行彻底退役）；②行=名称（色点+500 字重+省略+title 全名）与主指标（+1px 600 tabular）/3px 身份色占比条/辅助行（左=请求·速度，右=占比·费用+行内费用说明图标）；取色走 zuChartColor 身份哈希复用 .zu-chart-color-N 图表调色板（dot 与 fill 同类，同模型恒同色；与图表的 modelKey 身份在 provider 拆分场景可能异色，按显示名取色为快照侧最优一致）；占比分母=完整模型集合按指标的原始数值合计（avg_tps 不可加用有效最大值相对比较），排序/折叠/展开不改分母、不用格式化串；③排序复用 statSortSt/statSorted（原始精度、缺失置末、名称次键），指标下拉默认降序、方向按钮切换，费用关时 cost 残留态自动失效回 Token；排序点击经 statRankApply 原地重建行容器（不重建整卡）；④行点击选中与图表联动：statRankPick 按数据源分键，图表数据落地按显示名匹配组播种 picked.groupKey（chips/下钻同源），图表排行按钮选中变化/Esc 清除双向回写行选中，范围/归属键变化整体清理；⑤展开/收起：compact 3/standard 6/detail 8 复用三档切片，按钮「查看全部 N 个模型 ⌄/收起模型排行 ⌃」（上游带 models_total 截断时改「展开已加载 N 个模型」不冒充全量），项目卡走既有 GrowUp 底边固定、三卡走 positionTip 钳制，展开态 statRankExpand 按数据源分键；⑥样式：无表头/无边框/无嵌套卡片/无渐变阴影，字号走 --ui-font-size 阶梯（标题/名称 0、主数值 +1/600、辅助 −2、点 8px、条 3px 圆角、行距 6px、hover 用 surface-hover Token），窄档辅助行自然换行；⑦退役：statModelsTable/Head/Rows、pjRowsHTML/For、pjModelsHead、statModelRowStart、statHeadFiller、zu-turn-models 模型滚动区、R 排行卡片段与图表在场中性色覆盖（--zu-rank-color 行号着色体系整体退役）、projTipApplyModels/projTipExpanded/projTipList（展开统一走 statRankDoMore）；项目明细表（pj-table）与 tools 卡表格不受影响；tiny 卡片化 tinySet 收敛为项目表专属。回归：stat-sort/stat-responsive/stat-density/stat-kpi-differentiation/stat-visual-hierarchy（RESPONSIVE_CORE/TOOLS_STYLE 指纹随批更新）/usage-chart-core（取色改身份哈希断言）/turn/session/today/cost/project-tip/tooltip-span；真浏览器三档（1509/420/380）截图与结构探针核验。v674.1 审查修复批（两路独立审查 B1/M1/M2 同根 + 增量发现）：排行选中为唯一事实源——statChartRender 每帧按显示名解析组键同步 picked（rankPickName 挂载快照退役，清除/Esc/行取消不再被复活）；行→图写入组键（parts JSON，修显示名错键致全暗无高亮/下钻失效）；unpick/split 切换路径补图→行回写；项目切换（pjKey）清 pj:* 选中/展开；图表 opts.picked 接线补齐（自 v641 引入以来 chips 行/排行按钮 aria-pressed/下钻门控首次真正生效）；行取色哈希与图表 colorKey 同构（JSON([name])）；按下-点击配对改不限时已提交标记（对齐 A10-F2）；行内费用图标点击豁免选中；375px 媒体兜底补排行辅助行换行镜像；v674.2 复审修复：数据落地侧行→图播种恢复（明细点行后首开图表不再清活选中）、DoPick/DoMore 改不限时配对、mobile 换绑定清理恢复（projTipKey/projTipPj）。08 野赋值 projTipList 清理。编 v675：v674 已由行情芯片方向三角批（#773）与本批并行撞号，后合入者顺延；v670～v673 已由 768 追审补账/宠物环境预览/代理面档位色/watcher 安全批占用（开发期曾编 v670，同因顺延）
     * → v676 模型排行去圆角边框（2026-12-07 用户规格，参考 Magpie 排行设计）：分析壳 .zu-ana 不再套独立圆角卡（原 border 1px + radius 10px + 左右 8px 内边距 + 6px 10px 外边距），改与扩展区同节奏——仅上方 1px 分隔线（边框 Token）、左右圆角 0、左右内边距 10px，与 KPI/扩展区/页脚左右缘同宽对齐；四卡同改（tools 卡无分析壳不受影响）；排行/趋势图表视图共用该壳，内部 .zu-chart-section 图表卡保持原样。回归：tests/overlay-stat-visual-hierarchy 新增渲染级行为锁（四卡逐变体钉 border:0 / border-top 1px Token / radius 0 / padding 左右 10px，tools 卡零规则）；真浏览器量测（壳左缘 420 = 扩展区 = KPI = 页脚，右缘 992 同宽）。编 v676：v675 已上树（#776），取其后空位，并行在途批次撞号时按合入顺序顺延
     * → v677 左栏主导航「市场行情」入口（渲染端注入；2026-12-07 用户实报「侧栏看不到市场行情入口」+拍板渲染端注入路线）：宿主 nav.primary 每插件限 1 条（4.1.2 asar 插槽目录 maxItemsPerPlugin:1）已被「上下文洞察」占用，market 清单只声明在 sidePane.launcher（宿主 i18n 口径=侧边面板启动页扩展分区），左侧栏两种状态（启动页/任务列表）都不渲染 launcher 条目（CDP 实证）——新进程级分片 05-market-nav.js 在 nav-primary-slot-item（上下文洞察）之后克隆注入一枚同外观按钮（cloneNode 只借类名结构、剥 data-testid 与 data-extension-* 与 id 宿主身份属性、图标 zuIcon("activity")=清单声明的 lucide 名、文案 L()、代际属性随节点），点击复用行情芯片同款通道 requestHostAction("nativeContext","open-ext-view",{viewId:"market"})（11 分片同款，视图仍开在侧边面板）；门控=state.marketSettings.config 的 market_enabled && market_nav_enabled（与行情扩展 applySlotVisibility 同口径，渲染端无配置按清单默认显示），远控页（mobileMode）boot 早退+sync 摘除；对账拍 1200ms（05-sidebar-archive-button 同拍长，setTimeout 自续约+unref）+ body 直属子节点 MutationObserver + rAF 去抖双路幂等（侧栏折叠/重挂载自愈、位置漂移自愈、热重载旧代残留按代际替换、锚点缺席摘本代 fail-closed）；spawnInstance 末尾幂等启动（zuArchBoot 同位）、disposeOverlay 随代际摘除；回归 tests/overlay-market-nav.test.cjs 十例（注入/剥属性/幂等与旧代替换/位置漂移/门控含显隐/点击通道/远控/锚点缺席/语言跟随/dispose，桩含 detach 语义的 insertBefore）；模块计数棘轮 88→89（test_plugin_package，合入 v673 批的 05-diag-perf.js 后为 90）、观察器 11→12 与 5→6、对账拍 9→10（overlay-lifecycle）；设置行、docs/user-guide.md、specs/market-settings-panel.md 三处文案改口径（左栏＋侧边面板两处入口并存）。inject-main、快照协议、Python 零改动；编 v677：v676 已由 ana 去圆角批占用，取其后空位，并行在途批次撞号时按合入顺序顺延
     * → v678 行情视图懒加载（用户实报「点市场行情卡 2 秒才出现」）：①总览投影慢腿预算——报价/分时照旧等齐（本节核心、命中缓存快），日历/快讯超 1.5s 预算先带 data.pending:[...] 占位回投影（金十日历冷查可达秒级、缓存 6 小时，此前 Promise.all 整节被最慢腿拖死）；被让位的查询在引擎 SingleFlight 里继续跑完落 L2/last-good，成功结算唤 scheduleNotify 一次，打开中的视图重投即缓存秒回补齐（失败不唤防打环，占位等下一次自然/手动刷新给真实错误）；②页面总览事件/快讯空块按 pending 显「加载中…」而非「暂无」（无依据不下「暂无」的数据结论）；③左栏「市场行情」入口点击即时反馈：立即切「打开中…」并防连点，行情页壳 .mkt-tab 进 DOM 或 6s 兜底还原（打开链固定成本=主进程 1s 取队拍+宿主开视图机械，冷文件不动）。回归：tests/extension-market 总览预算三例（慢腿占位/结算补齐唤通知/失败不唤）、tests/extension-view-market 占位渲染、tests/overlay-market-nav busy 三例；specs/market-ui.md §8 overview.data 增补 pending 字段。编 v678：v677 已上分支（左栏入口），取其后空位
     * → v679 记录弹框新增「ZCode 已自动用卡」（用户规格；2026-12-07）：5 小时卡不止本引擎会核销，宿主自己的 autoplay 也会——此前记录里只有本引擎的命中与核销，事后分不清一张卡是被用掉了还是过期作废（当日实报：宿主 18:28:58 自己核销了最早到期的那张，用户把它之后约 2.5 分钟的旧帧当成用卡后的状态，以为那张卡白白过期）。引擎在既有外部重置同步的观察点（reset 链看到 lastUsedAt 前进）补记一条 ext：只记实例存活期间新出现的用卡（重启或热换后的首见是旧闻，不记）；本引擎自己刚核销成功、或同键重试还没定论时不记（已有「核销成功」行，认领窗 10 分钟）；行时间取服务端用卡时刻；对比用卡前后的卡列表，能认出时附目标卡到期时间（autoGoneCardExpire：用卡当时未过期且已不在新列表的卡里最早的一张，认不出不猜）。界面：事件名「ZCode 已自动用卡」、说明「ZCode 客户端自己用的，非本插件」，文案只在界面层。纯加法：决策、冷却、提频与外部同步的唤醒语义不变。回归：tests/quota-auto-reset.test.cjs 三例（认卡纯函数、宿主用卡记一条且首见不记、自己用卡不记）与 tests/overlay-quota-auto-reset-settings.test.cjs 弹框行渲染一例。编 v679：v676 已随 #777 进主线，v677（左栏行情入口）与 v678（行情视图懒加载）已被未合并的在途行情分支占用，按合入顺序顺延
     * → v680 行情页壳内优化（用户裁决：优化点应在壳内不在按钮，v678③按钮「打开中…」反馈撤除——壳进容器后按钮探测不到还原时机，实测卡到 6s 兜底）：①会话缓存秒开——每节成功快照裁剪落 localStorage zusage3.mktViewCache（仅 quality 正常、总量 128KB 帽、超限不写），下次打开/切节先绘缓存数据（节首「缓存数据 · HH:MM 更新」小标，30 分钟内有效，过期不绘不误导），真快照回来原样替换，重开不再白屏等网；②刷新不闪加载：refresh 在途不清既有内容（原本就没清，保持现状并加注释钉住）；③v678 慢腿预算与 pending 占位维持（扩展侧，随扩展宿主重载生效）。回归：tests/extension-view-market 缓存三例（秒开带缓存标/成功快照回写/过期忽略）。编 v680：v679 已由 arc 记录弹框批占用（含于本集成构建），取其后空位
     * → v681 左栏入口直开（用户复测：点开仍 2 秒才出现容器——上一轮只治了壳内数据，容器链路本身才是大头）：点击改为渲染端 fiber 上溯找宿主 onOpenTab 直接递 extension-view 标签描述符开视图（11 分片上下文明细同款、产线验证），毫秒级出容器；文件链（主进程 1s 取队拍→ext-open-request→扩展→宿主）固定成本约 2s，降为找不到 onOpenTab 时的兜底。视图 id=plugId+"/market"（锚点 data-extension-item 去尾段），描述符形状与 11 分片一致。回归：tests/overlay-market-nav 直开命中/兜底两例。编 v681：v680 已上分支（页壳内优化+arc v679 集成），取其后空位
     * → v682 行情芯片直开（用户复测：左栏入口已秒开，点行情芯片仍 2 秒——芯片点击还在走文件链）：芯片点击接 05 分片 zuMktNavOpenDirect（typeof 守卫跨片调用，左栏入口同款 fiber 上溯宿主 onOpenTab 毫秒级出容器），找不到宿主入口才回退原 open-ext-view 文件链；旧代死监听自卫与 hideMktTip 保持前置。回归：tests/overlay-market-chip 点击兜底链照旧（桩无 fiber 走兜底）。编 v682：v681 已上分支，取其后空位
     * → v683 速度格子并行子代理个数角标（2026-12-07 用户规格「多个子代理的速度是叠加的，用户看起来会以为是一个的速度」）：子代理面数值是全部运行中子代理估算 t/s 之和（v97），个数此前只在全称（aria-label/data-zu-full 的 ×N、tooltip「N 个子代理合计」、菜单）——v461 已证「子×N」文本进不了固定宽格面（「子×N·1286.5」被省略成「子…」）；现并行 ≥2 时条面格在图标右上角挂数字角标（07 zuSpeedIconHtml 加 cnt 参出 .zu-siw 包裹 + .zu-si-cnt，06 绝对定位与令牌字号 calc(var(--ui-font-size,14px)-5px)、继承当前色无裸色，不占文本宽度、窄档与药丸紧张档去标签去单位也去不掉；aria-hidden 不与全称 ×N 重复播报），精简 chip（无图标）面内上标「子³ 831.6t/s」（zuSpeedFace autoWidth 分支带 sup 字段、zuSpeedFaceHtml 出 <sup class="zu-sp-sup">，按内容定宽无宽度压力、带个数时点让位；英文 A³）；并行数增减（2 个变 3 个、3 个变 2 个）进 08 相位签名（07 新 helper zuSpeedSubCnt/zuSpeedPhaseSig，08 typeof 守卫调用同 zuSpDispPick 惯例）——同相位快速路径只重写面、图标不动，签名失配走既有整格重写链；zuBarSpeedView 的 activeCount 桥字段不变、引擎与数据链零改动。回归：tests/overlay-speed-slot.test.cjs 角标、上标与签名断言，变异 M1–M8 全杀（阈值恰为 2、同相位个数变化整格重写各有专钉）；视觉以无头 Chrome 按真函数+宿主同款注入 CSS 做四档面型像素验收（角标不裁、上标成字）。编 v683：main 基线 v674，fork/main 已落 v675（#776）与 v676（模型排行去圆角边框）、行情扩展线占 v677 至 v679、左栏直开线占 v682，按占号顺延取下一空位
     * → v684 更新后自动第二跳（opt-in 默认关）+ watcher 文案（2026-12-07 用户需求「点击更新后启动就变化」）：ZCode 更新器换完 app.asar 立刻自动重启，新实例可能赶在自愈落盘之前启动（状态栏缺席，需手动再启动一次；实测本机自愈全程约 1 秒，赛跑有胜率但无保证）。①patch_install.py：watch_heal 成功且客户端在跑（= 该实例启动早于自愈落盘）时，在 config.json heal_second_jump_enabled === true（缺省关，「自动修复后不替用户重启」明文规则的显式豁免）下原子落 asar-second-jump.json 标记（version/asar 归属/30 分钟新鲜度/60 秒未来偏斜门）并脱离式拉起 second-jump 等待器；等待器原子认领（os.replace 成 .claimed，并发第二个落空）后轮询判据——客户端全退→放弃（用户自己关了，下次启动自然带上）、在跑主进程全部启动于 healedAt 之后（5 秒 slack）→放弃（已带上注入）、~/.zcode/projects 会话静默 ≥300 秒才动作、30 分钟窗口内从未静默→过期；动作=桌面通知预告→温和退出（macOS AppleEvent quit / Windows taskkill 不带 /F / Linux SIGTERM，25 秒未退出即放弃）→按 install_monitor._maybe_relaunch 同款安全审查裸拉起（提权不拉起、exe 推导不出不拉起、不带任何 argv）→12 秒内确认新进程并通知，全程 [second-jump] 行写入 watcher 日志；②⚙ 面板「更新后自动重启以装载状态栏」开关五件套（06 行声明+状态行、00 启动态+supported、01 帧合并、09 勾选同步+乐观点击，远控页不渲染，旧主进程置灰提示重启），domain-settings setHealSecondJumpEnabled、inject-main heal-second-jump 动作路由+healSecondJumpEnabled 状态字段+同名 getter；③修正两处「约需十几秒」重打包文案（实测改为「通常一两秒；慢盘或杀软实时扫描下更久」）；④macOS Gatekeeper「已损坏」根因修复（4.2.0 更新实测复现+用户手动豁免后退出重启复验）：更新器换下的新包带 provenance（系统保护属性，用户态 xattr 清不掉），Resources 里新增的锁/暂存包/改写的 asar 任一项都破 Developer ID 封条，首启即被拒——自愈失败的尝试也落了锁与暂存包，更新器自动重启那一拍被弹窗挡死、语法自检子进程被 SIGKILL，用户被迫手动豁免；修复走「延迟注入」路线（用户拍板 B，弃重签优先）：watch_heal 在 macOS 且客户端未运行时整段静默让位（bundle 之外的 RUNTIME 状态也不写），注入交给 SessionStart 安装链——应用跑起来后胜利在先，落笔不再威胁首启，Windows/Linux 无此执法保持原路径；_macos_reseal_after_write 挂两处 asar 替换点之后（桥快路径+主替换）兜底：xattr 探测 bundle 无隔离/来源标记＝旧 bundle 破封条照常启动（4.1.2 全周期实证），不动厂商签名＝零钥匙串再认证；带标记才清隔离+codesign --verify（未破绝不动签名），再 --force --deep -s - ad-hoc 重签（bundle 结构门；工具失败仅提示手动豁免不阻塞；已知残留：带标记 bundle 每次更新后首次取凭据可能要一次钥匙串密码，重签换身份的固有代价）；⑤App Management 根治（loader 换名，用户拍板「现在继续做」）：TCC 拦截的根因＝动手的 Python 住在应用外的数据目录（系统眼里「别的应用在改应用」），而运行中的 ZCode 改自己的包＝自我更新语义零授权（宿主更新器同款）——_replace_pending 在 macOS 走 _try_loader_swap：RUNTIME 落 asar-swap-request.json（version/id/stage/target/size/createdAt 契约，25 秒等 ack），inject-main 热更节拍 consumeAsarSwapRequest 消费（originalFs 绕开 *.asar 归档感知 fs；归属门只认本进程 resourcesPath 的 app.asar；形状/新鲜度/尺寸门任一失败即 ack ok:false 撤请求不冒险），renameSync 完成换名后 ack 回显 id；Python 见 ok 即零授权完成替换且不再重签（零钥匙串成本），失败/超时回退直改＋自动打开 App Management 设置页指引；请求文件双方随手撤，防 loader 迟到双换。回归：SecondJump、MacosReseal、LoaderSwap 全套+inject-asar-swap 十例+watch_heal 让位门+变异审查补的边界用例+Windows 收尾用例补 IS_MAC 桩。编 v684：市场线 feat/market-nav-inject 已在途占用 v677–v682（含并入的 arc 记录弹框条目）、速度格角标批已占 v683（#778 已合入 main），按合入顺序取其后空位，并行在途批次撞号时按合入顺序顺延
     * → v685 行情线并入 v683 基线（纯记账）：分支相对 fork/main 的分片改动（v677~v682 各条）重录到 v683 基线之上，merge 使基线代际与本分支 VERSION 同为 v683，check_overlay_version 要求分片改动相对基线递增；无新增行为，界面与 v682⊕v683 集成构建一致。编 v685：本条原编 v684，与 update-heal 批（#779）撞号，按合入顺序顺延
     * → v686 鸣谢与支持（specs/supporters.md）：设置底栏新增「鸣谢与支持」入口（contact 后、feedback 前），独立名单弹窗复用 openMpShell 壳（九态视图/展开搜索分页/单层互切二维码弹窗）；远程公开名单按需只读取数（domain-supporters.cjs 新域 + supporters-get），二维码资产与展示零改动。编 v686：本条原编 v685，与行情线记账批撞号，按合入顺序顺延
     * → v687 supporters 弹窗显隐压过规则：.zu-sup-* 的 display:flex/grid 类压过 [hidden] UA 规则，折叠态搜索框/分页钮真渲染常显——真机渲染验收抓到（vm 看不到计算样式）；补 .zu-sup-ov [hidden]{display:none!important}（.zu-cs-overview[hidden] 同款先例）+ 源码契约回归钉
     * → v688 supporters 标题心形同行修复：宿主页面样式 reset 把弹层内 svg 置 display:block（QA lab 宿主页无此规则，真机实报）——注入 span 改 atomic inline（.zu-sup-ov .zu-mp-title>span 一条规则收拢间距/基线/暖金色），09 去内联样式；并入浅色加深组＋源码契约回归钉
     * → v689 supporters 三处用户微调：hero 加副行「因为有你们，开源之路不再孤单。」（subtle 小一号）；ready 态「更新于」日期行移除（状态行仅离线缓存/刷新中出现）；底栏入口去心形图标改纯文本
     * → v690 supporters 授权头像＋网格对齐：行内可选 avatar 键（严格 URL 白名单＝数据分支 assets/ 同域同径 .webp，渲染端 img 覆盖首字、加载失败回退、非白名单丢弃）；CLI add/edit --avatar（Pillow 居中裁方→128×128→webp q65＝Squoosh 同源编码器）；网格改 flex space-around（用户指定对齐，卡片 basis 30%/44%/86% 三档）
     * → v691 supporters 日期到日（用户指定）：month 放宽为 YYYY-MM 或 YYYY-MM-DD（真实日历校验、≤ updatedAt 日粒度），卡片显示 2026.12.08 形态；CLI/域/渲染三处正则同步＋fixture 3 份
     * → v692 宠物终态标签泡自动退场：状态标签（已完成/已出错/已取消）自带 10 秒 TTL——宿主终态后相位恒 success、引擎又先置 idle 吞掉后续快照沿，常驻标签泡永无收口一直挂在宠物头顶；运行中标签保持常驻，有界 flavor 泡到期归 flavor 自己的 TTL，常驻 work 台词泡承接终态标签也进 TTL（chatty 档主路径）
     * → v693 month 时区宽容窗（用户实报）：UTC 基准让东八区维护者当天录不进本地当天——带日形态比较放宽 24h（防伪造仍是有界：最多允许本地「今天」）；域/CLI 同步＋fixture 2 份
     * → v694 项目行运行圈改宿主同款弧线（2026-12-08 用户实报「没有转动的动画」并附宿主转圈参考件）：活体探针实证 v578 的 1.5px border 圆弧环 transform 确实在动（键帧注册、playState running、宿主动画能力正常、活体页隐藏探针三采样值转动），但 12px 面积＋单缺口细边环的旋转肉眼不可辨——按参考件改与宿主会话行转圈完全同款：ZU_ICONS 新增 loaderCircle（lucide loader-circle，体内 stroke-width 2 覆盖＝12px 实效 ≈1px 与宿主 16px×1.5 等重，grip/chat 先例），05 分片 zuProjRunBuild 改 innerHTML=zuIcon("loaderCircle",12)（固定工厂产物无用户输入，05-market-nav 同款；typeof zuIcon 守卫＝pet-center 沙箱先例；裸 <svg 不新增，工厂是全部线性图标唯一 <svg 出口的棘轮契约保持），.zu-proj-run>svg 显式 display:block/100% 定宽高（v688 svg reset 教训）；旋转动画引用宿主自家 @keyframes spin（参考件 animate-spin 的动画源，真机 CSSOM 实证注册且活跃、与宿主改动同进退），zuProjRunSpin 键帧与 prefers-reduced-motion 守卫退役（宿主 animate-spin 无守卫，守卫会复现「圈停宿主转」异貌）；颜色改 color: Token 链喂 currentColor（Token→宿主变量→字面量回退链字符串不变）。回归：tests/overlay-project-running-spinner.test.cjs 源码契约钉（spin 键帧引用、旧键帧与守卫零残留、00 注册 loaderCircle、05 zuIcon 调用、svg display:block 钉）；四处 VERSION 钉随批顺延 v694（overlay-notes 两处/market-chip/subagent-row/substat，subagent-row 与 substat 读构建产物须 rebuild）＋task-background-running 的 loaderCircle 摘除钉改复辟钉。inject-main、快照协议、Python 零改动。编 v694：原编 v691/v692/v693 三度被并行批（#795/#796/#797）抢先落库，按合入顺序顺延
     * → v696 速度格并行数角标削顶修复（2026-12-08 用户实报截图「子上面的数量，超出顶部被裁剪了」）：v683 的 .zu-si-cnt top:-4px 在真机削顶 2px（根因与修法见上方 v683 注释块内的 v696 注记；无头 Chrome 按产物原样 CSS 量矩形复测：旧值两档字号均精确复现 badgeTop 1<cellTop 3 的 2px 削顶、新值 badgeTop 5=内容盒顶 0 削顶；当年 v683 夹具放行疑因图标按 16px 固定尺寸假设）；.zu-si-cnt CSS 原文锁随改（tests/overlay-speed-slot）。编 v696：原编 v686（基线 514c86ab=v685 之后下一个空位），推送前 fork/main 已落 v686 鸣谢与支持批与 v687~v694 各线，v695 在途（性能 P1 与 #805），按合入顺序顺延取 v696
     * → v697 联系与支持弹窗短视口内滚（每日巡检 WDA-131，上轮记录 W9-1；2026-12-08）：壳 .zu-mp-modal 的 max-height:76vh 只约束内容盒（content-box），内容高过它时先溢进下内边距、再画出圆角框外——隔离 Chromium 实测 800×400 两张艺术码卡的说明与「查看支持者名单」行落在壳外 72px（#786 加 supnav 行后更易触发；v652 注释与 specs/contact-support.md 写的「短屏靠壳 max-height 内滚」在实现里并不成立）。只给 .zu-cs-overview 加内滚不够：壳仍按 76vh 截，800×500 这种原先装得下的高度会多出一条滚动条、二维码底部被裁约 17px（实测）；所以高度帽一并改成 calc(100vh - 74px)——按视口留 16px 上下边，壳是 content-box，帽要连 40px 内边距与 2px 边框一起扣（只减 32px 时壳会比视口高出 10px，实测 800×400 顶部到 −12.5px）；内容装得下时与原先一样不滚，装不下才由 .zu-cs-overview{min-height:0;overflow-y:auto} 内滚（.zu-sup-body 同款做法）；宽度断点、卡片与颜色规则零改动。回归：tests/overlay-contact-support.test.cjs 源码契约钉（高度帽与内滚规则在位、后续规则不改写 overflow）；四处 VERSION 钉随批顺延 v697（overlay-notes/market-chip/subagent-row/substat，后两者读构建产物须 rebuild）。编 v697：原编 v695，#808 先落库取 v696，按合入顺序顺延
     * → v698 名单秒开（用户体验反馈）：supLastGood 会话级内存缓存——打开先渲上一次有效名单（「正在刷新」提示）再后台更新，消除反复开关的 loading 空窗；首开仍 loading（跨重启由域磁盘缓存兜底）
     * → v700 限额恢复自动续跑 4.2 适配 + 早发豁免空闲门（2026-12-08 用户实报「重置 5 小时额度后没触发自动续跑，是不是 4.2 失效了」；号段让渡：并行在途的 RaxBox HUD v41 本地集成构建 raxbox-hud-v41-integ 未提交、等用户本地验收，已占 v699 落到运行目录，本批顺延取 v700，HUD 线落库时按合入顺序原则重排）：ZCode 4.2 把限额横幅从 v4-session-quota-banner 换成 conversation-credits 系列且文案不再带重置时刻（真机 DOM 实证），前台武装路径整条失活、只剩 db 对账路径，而它自动切会话前的「用户空闲 30 秒」门与「用户盯着横幅等续跑」主场景互斥（真机：15:43 撞限、15:47 手动重置，早发一直 wait，16:03 用户点宿主「续期」后条目被对账撤下，全程零发送）——横幅锚点扩 conversation-credits-buy（region 上溯与 sid 校验不变，非会话区自然不武装）、文案解析不出时刻按额度源 fiveHour 窗口兜底（撞限时刻窗口 resetsAt 恰为限额重置时刻；数据缺席/源非 ok/stale/无 resetsAt 仍不武装，fail-closed 口径不变；旧文本时刻优先）；早发路径豁免空闲门（维护者拍板：重置已发生+开关已开=授权尽快续跑，发完照旧切回），到点路径照旧等空闲。回归：tests/overlay-quota-auto-resume.test.cjs 三案（4.2 武装+秒毫秒自适应 / 兜底 fail-closed 五态+旧文案优先 / 早发豁免+到点对照）。编 v700：原编 v699，与未落库的 HUD v41 集成构建撞号让渡，按并行在途占用顺延
     * → v701 资源与性能中心 v0.4.6 同步收尾（上游基线补记 16d1254b）：报告新增「长帧构成」段（≥100ms 长帧明细环按本插件/无脚本帧/第三方前 3 归类并排，self 环按帧窗归并给出「回调之后同一任务里的其它工作」差值，明细无注入来源时提示源码地址可能未生效）与补页按触发方式三类聚合（滚动/初始/其它：行数求和、总耗时/常规中位数/最长，差分推断条目不进聚合，下界口径如实标注）；修 jump.max 与 nav.maxPx 被当毫秒显示成「240ms/64ms」的量纲错误（位移是像素，新增 px 格式化，钉死错误单位的测试随改）；关再开「画面跳动归因」清最近一次成功补页时刻（重开后 500ms 内的跳动不再被旧时刻误归为紧跟补页）；主进程日志轮转候选位耗尽（readdir 瞬时失败退化 max 扫描等防御路径）从「丢弃本批」改为上游同款「继续写最新一代归档」，样本绝不丢、每进程只告警一次；维护页「宿主/上游参考」文案、注册表与补丁分片头注释、THIRD_PARTY_NOTICES 的上游基线一并补记 v0.4.5=520b224f 与 v0.4.6=16d1254b；验收脚本 PATCH_KEYS 补 stormGuard 成 14 项。「节流窗口」报告段按架构分歧不移植：本实现风暴期下限实时计算不落样本环，无按窗口分组的载体（上游对持久日志样本做）。真机验收与 4.2.0 登记已随本批落地（登记表条目、证据注释与镜像钉测试同批）
     * → v702 鸣谢弹窗方案 A+ 紧凑改版（2026-12-08 设计定稿；v701 号段与主线在途批撞号并档）：名单即主体——紧凑头/五列 Grid 三行滚动/底栏单行/壳 border-box 钉死，详见本分支 faa60d25 提交与 specs §1；同批并入名单新鲜度 TTL 24h→5min（用户指定）：domain-supporters REVALIDATE_MS 24h→5min——validatedAt 5min 内非 force 零网络、过期打开名单自动重验（手动刷新仍即时 force）；304 重启 TTL 语义不变，7 天离线展示窗不变；specs §2 同步，域测试年龄 1h→1min 适配（27/27 绿）。渲染端零逻辑改动，仅台账/版本号。编 v702：紧随 v701 本分支顺延
     * → v704 增强模型候选列表跟随滚动（2026-12-09 用户实报截图「下拉列表弹出后滚动设置页，列表不跟随输入框」）：原生 datalist 的建议弹窗是 Chromium 管理的浏览器级 popup（视口一次定位），设置面板 .zu-settings-body 滚动时不重定位——列表悬空脱节；改为 row 内 absolute 自绘浮层：.zu-ep-model-list 从 datalist 元素换 span role=listbox（absolute top:100% 锚 .zu-ep-model-row relative，处于滚动流内天然跟随，零定位 JS/零滚动监听），候选项 button.zu-ep-model-item role=option（dataset.value 承载模型 ID）；注意 [hidden]{display:none} 显式钉（列表 display:flex 特异性会吞掉 UA hidden 样式）与列表项按钮特异性（.zu-settings .zu-ep-model-row button / .zu-settings .zu-ep button 两组 0,3,1 规则会命中列表项，item 规则用 0,4,0 压过）；交互对齐原生习惯——聚焦/点击/输入时弹出并按输入子串过滤（大小写不敏感）、↑↓ 环绕高亮 + Enter 选中、Esc（菜单开着才 stopPropagation）/外点（document 捕获 pointerdown，open 挂 close 摘）/focusout 关闭，列表项选中走 pointerdown+preventDefault（Windows Chromium button mousedown 夺焦会先 blur 关菜单吞掉 click，preventDefault 后两平台同稳）再合成 input 事件走既有脏状态与测试区失效链，自由手输能力不变；列表 max-height 246px 内滚 + overscroll-behavior:contain（滚到边不带动面板）+ 主题 Token 双回退链；09 分片填充点 option→button、三处清空统一 epModelListReset（hidden/aria-expanded/外点监听一并复位）。回归：tests/overlay-enhance-cache.test.cjs 断言改 dataset.value 并加 hidden 复位钉。主进程、inject-main、Python 零改动。编 v704：原编 v703，推送前发现运行目录在途批已占 v703（并行会话未落库部署），按并行在途占用顺延取 v704
     * → v705 宠物 dock 重映射瞬移修复（2026-12-09 用户实报「甩抛落地向右弹飞再回原位」；v703 被运行目录合并件标记占用，跳号顺延）：AdjustStage 的 dock 重映射旧门含「右缘漂移 >8px」，而 ZCode 4.2 会话胶囊宽度随内容抖动（处理中/文件变更计数）且短瞬消失重现（活体 11 秒采样 0↔161px 闪变实证，dockLeft 复位后首见即无条件重映射），把非 userPlaced 宠物按全舞台比例瞬间拉进胶囊区；甩抛拖住宠物时 AdjustStage 冻结、松手「落地」一刻结算累计位移＝「向右弹飞」，胶囊缩回＝「回到原位」，静止松开握持短累计小故不触发。修法：门改结构性变化（可见胶囊计数变化 / 行左缘移动 >8px / 首见），内容性宽度抖动只记账不搬宠物；另加单只演员位移 >24px 不搬的下限（大位移宁可不动，瞬移即用户实报的弹飞）。回归：tests/overlay-pixel-mascot.test.cjs 新增回归用例（首见自举/内容变宽不搬/同结构重复观察不动/结构变化照搬/大位移拒搬/闪变重现不拽）；重铺舞台随 dock 状态一并归零自举旗（新演员集＝新自举）。编 v705：原编 v704，v703 让位运行目录合并件标记、v704 已被增强模型候选下拉批（#829）占用，按合入顺序顺延
     * → v706 资源与性能监控诊断列表浏览冻结与吸顶控制头（2026-12-09 用户实报滚动查看诊断时间线时新数据不断把条目向下顶走无法具体查看；原编 v703，因并行批占 v704/v705 按合入顺序顺延取 v706）：05-resmon-tooltip 诊断 Tab 在向下滚动（scrollTop>4）、展开事件详情、选中文本或手动点击暂停时锁定当前已渲染事件快照（LAST 仅在写入 DOM 后提交，保留 200 条环溢出前的阅读条目），后台 1s 心跳与 store 刷新只原地更新吸顶状态条的新事件增量计数（按当前场景精确统计且跨环溢出不丢数，带 aria-live=polite）与头脚状态，不再销毁重建 .zu-rc-body（不中断滚动条拖拽、选字与点击）；滚回顶部且无展开/手动暂停时自动恢复实时，吸顶头（top:-1px 消分数 DPI 透缝）新增手动「暂停/恢复」与一键「查看最新/回到顶部」按钮（高度随字号刻度恒定零跳动，Token 全包装兼容深浅主题）；焦点恢复改用 focus({preventScroll:true}) 防抢滚且隐藏按钮焦点安全回落，点击切换展开项时锚定点击行视觉偏移；切 Tab/关闭/dispose 清理快照与监听；06-instance-dom-and-styles 将重复的 panel scroll 监听合并进 syncSettingsScroll 以严守 CV-03 监听预算。回归：tests/overlay-resmon-tooltip.test.cjs 新增 6 组浏览冻结/展开冻结/手动暂停/环溢出/筛选计数/对抗修复用例，tests/overlay-settings.test.cjs 补 syncSettingsScroll 触发 sysmonWantRecalc 用例
     * → v707 叠塔上限 5→100＋自由停放全权参与叠塔（用户规格「改为最大 100；自由停放的也支持叠塔物理、找塔、当塔」；原编 v670 基于 #755 基线长期在途，2026-12-09 由后继会话代收口合并，v669/v670 已被主线占用按合入顺序现编 v707——v658/v660/v661 已随 #755 上树，运行目录手术件已见 v662~v669（v666 合并线/v667 收缩重锚/v668 展开向上生长/v669 统计卡内滚帽））：①ZU_MASCOT_MAX_TOWER 5→100，叠塔链遍历的三处防御帽（StackDepth/IsDescendant/FindTopOfColumn 的 guard<10）同步改常量 ZU_MASCOT_TOWER_GUARD=128——旧帽会把百层塔的深度判定截断在 10 层；高塔摇晃摆幅按 min(d,9) 封顶（线性放大到百层会甩鞭）、骑者 zIndex 封顶 29（深塔不盖住拖拽层 30）；实际可叠层数仍受在场演员数约束（名册/positions 帽 16，一只演员一塔位，100 是上限常量不是生成数量）。②自由停放接入叠塔全链：FindStackTarget 撤销 free 双向排除（不再「既不找塔也不当塔」），composer 同地面过滤在 free 舞台天然恒真（GroundY 恒 0），改由竖直邻近门把关——悬在塔顶落点上方 48px 之外不吸塔，贴近塔顶松手即上塔；拖拽收尾（EndDrag）free 分支先找塔，上塔不写 freePositions（位置随塔，旧停放位留待下次铺开复位）、取消出口照旧不上塔不落盘；有界飞行子步加「下落途中找塔」（vy>0 且到达塔顶落点即叠上，与 composer 同口径，上塔即 flightSave=false）；SyncTowerPositions 增加 free 塔基分支（保持停放位不吸附队列地面，骑者照常粘支撑＋摇晃＋层级）；RenderStage free 分支从「只渲染」改为先塔身对账再渲染（maxTowerDepth 传真值，猫的彩虹极光在高塔正常触发）；抽底补位对 free 新塔基原位接管并重归一 fx/fy（不落盘）；互撞把停放中的 free 演员判静止障碍（用户摆位不被推走，飞行体照常弹）；FreeReset 铺开即拆塔；缩窗/宿主重挂重钳位跳过塔身（防把骑者拽回旧停放位）。③顺带修复：PhysTick 原从不步进自由舞台（FreeRec 不在 zuMascotStages，rAF 环只扫 composer 舞台与预览）——freeThrow 起飞后在生产环境无步进环，演员悬停冻结到任一取消出口才落定；现 PhysTick 幂等纳入 FreeRec（有界飞行、下落上塔、互撞由此驱动；PhysPending/AnyDragging 本就扫 frec，ArmPhys 静止门不空转）。测试：overlay-mascot-physics 增百层塔高、free 拖拽上塔/不当塔边界、free 飞行上塔、塔基不动被弹、抽底重归一五组。
     * → v708 增强模型下拉宽度对齐输入框（2026-12-09 用户实报截图「下拉面板比输入框宽」）：浮层锚从整行 .zu-ep-model-row 改为新增的 .zu-ep-model-inputwrap（只包输入框，relative＋flex:1 继承原 input 伸缩位），left/right:0 相对 wrap 即与输入框同宽，不再盖到「拉取模型」按钮右缘；@480 断点 flex-basis:160px 同步挪到 wrap；row 自身 relative 保留无害。回归：tests/overlay-ep-model-dropdown.test.cjs 钉 wrap 锚定。编 v708：紧随 v707 顺延
     * → v710 资源中心 Tooltip 按下保活（原 v502，2026-11-30 未上树线归位重放）：指针在 tip 内按下到松开之间后台刷新不重建——重建会把按下的那个按钮换掉，mouseup 落在新节点上、与 mousedown 目标没有共同祖先，click 不派发，这一下点击就被吞掉（应用页的运行时长每秒变一次，等于每秒重建一次，按住 40ms 的窗口里正好落了一次）。压下的刷新在松开/取消后的下一拍补上（setTimeout 排在紧随 mouseup 的 click 之后）；用户动作触发的重建不受此限；按下超过 10 秒按已松开处理（mouseup 丢失时不至于永久停刷新）。与 v706 诊断列表按压保护并存：本批是全 tip 范围的通用门（pointerdown/pointerup/pointercancel 三监听），v706 的 ZU_RC_TIP_DIAG_PRESS_AT 仍负责诊断页签滚动钉住与选择保护的精细化。回归锁 tests/overlay-resmon-tooltip.test.cjs。
     * → v711 Usage Inspector 3.1 增量优化（Issue #815 + 最终确认布局）：核心五指标与无边框 Magpie 模型排行保持不变；缓存命中率升格常驻扩展区第 1 瓦片（+4px/700，统一 statCacheEval 严格区分有效/真实0/未知/不适用/非法，按 raw ratio 四档着色并在 ZU_TOKENS.cache 登记双主题色，WCAG 对比度全宿主主题 ≥4.5:1，不触碰速度十档），缓存读取紧邻第 2 瓦片，输入缓存构成条三档密度均可见且按连续 raw 比例同档着色；元信息行改左侧原子活动摘要（representedMetricIds 去重工具/重试/错误，zusage.py 零新增 SQL 派生可选全范围 provider_count/provider_unknown，无完整源项诚实 DEFERRED）与右侧完整 24h 秒精度时间范围（无竖线无时间范围标签、逆序/非法显不可用并记诊断、禁 Date.now() 补填），移除目标四卡底部 .zu-stat-time 页脚（速度/工具等非目标卡零波及）；所属范围说明迁入可访问范围按钮与轻弹层（独立于放大镜详情入口，Esc 先收子弹层）；三档密度彻底解耦能力门控（仅改排版间距与模型 3/6/8、项目 3/5/8 切片），分析区收敛为「模型排行/趋势分析」与全部项目「项目排行/模型排行/趋势分析」（移除重复明细|排行子 Tab，本地视图解耦图表能力，趋势不可用展示静态真实原因，保存偏好与运行时回退分离，迁移幂等）；根治 E03 分析页签与图表 chips 按钮 pointerdown 只记槽不提交却被 click 误吞的点击失效缺陷，同步更新设置页密度说明与 specs/stat-inspector-3.md §10。编 v711：原编 v703，执行中 v704~v710 被并行批按合入顺序占用（含 #834 已先合入 Inspector 真机点击死修复与 statTipWidth 分档，本批吸收其形态并去掉重复实现），按合入顺序顺延
     * → v712 缓存命中率展示裁决「展示实际」（用户对 v711 实机 <100% 形态反馈「展示实际，不要这种的」）：statCacheEval 触界/跨档场景不再用 <N% 约等形态（<1%/<100%/<90%/<70%/<40% 整族退役），一律改两位小数实际值——浮点归一（Math.round(pct*1e10)）后走 4 位十进制整数路径向下截断（floor 浮点往返本身有损，69.99→69.98 实测），pct<0.005 极端极小值向上取整到 0.01%（仍 very-low 不跨档）；hover title 精确比率与原始值不变；G02 向量/渲染级断言与 spec §10.2 同步
     * → v713 速度格运行状态图标语义化＋数量基线排列（2026-12-09 用户规格「子代理扳手图标语义不准确、角标拥挤、缺视觉层次」；RaxBox 视觉规格「三、最终确认的视觉规格」九态图）：①图标出口 zuSpeedIconHtml 改收整个展示视图、新增纯函数 zuSpeedIconKind 从 kind/phase/toolName 派生图标类型（subagent=单机器人 bot、并行 ≥2=错位叠层双机器人 bots、kind=tool 且 toolName=Agent（子代理暂无有效速度的合成态，08 synthesizeBackgroundStats 既有结构）也用单机器人、toolgroup=层叠、skill=代码、thinking=动效脑、普通工具=扳手、其余沿用 v77 相位映射）——层叠/代码路径与 02 分片 tooltip 左卡 icoPaths 同源（分片自包含不跨片引用）；机器人=lucide bot 同族 24 盒线性头形（圆角头+天线+双目点），叠层 0.78 缩比、组内 stroke-width 2.44 补偿保 1.9 视觉线宽。②数量与速度分离：v683 图标角标（.zu-siw/.zu-si-cnt 绝对定位）与 chip 上标（.zu-sp-sup）整体拆除，并行数量改走标签槽 .zu-sp-cnt（正常基线、tabular-nums、dim 低强调；图标↔数量 -2px 抵 gap 成 3px、数量↔速度 5px；药丸/紧张档 gap 3px 归零外边距），v696 削顶类问题随出盒定位消失；数量进标签槽后自动继承窄档/药丸紧张档「有数值去标签、roomy 回显」既有响应式合同。③条面/药丸子代理面去「子」/「子·」前缀（单子=图标+数值+单位；数量兜底保留「子」标识不伪造 0）；单位按 v485 口径放得下就带（无数量面 ≤6 字符、带数量面 ≤5 字符——1286.5+数量+单位超 6.6em，先让单位）；单位贴紧改留 3px（抵 5px gap 取 -2px）。④精简 chip 保留「子」语义：单子沿用「子·」/「子」贴紧、多子改基线「子×N」（上标退役）。⑤签名 zuSpeedPhaseSig 从「phase#个数」改「图标类型#个数」（livePhaseCur/liveIconCur 与实际渲染图标同源，12 分片 liveIconKind 测试缝值域扩充）——普通工具↔单子代理↔多子代理、Agent↔Skill↔工具组、个数增减全部走既有整格重写链换图标；zuSpDispPick/状态机/聚合口径/TPS_BANDS/tooltip 零改动。回归：tests/overlay-speed-slot.test.cjs 面模型/签名/图标出口/CSS 锁全量随改＋新增 5 个用例扩展覆盖，tests/overlay-update-live-scope、tests/overlay-bridge liveIconKind 随改。编 v713：原编 v712，推送前 fork/main 已落 v712（#841 缓存命中率展示裁决），按合入顺序顺延。
     */
    var VERSION = "v713";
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
      narrowCheckAt = 0, narrowMeasureKey = "", narrowWidths = null,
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
      speedSel = { range: "recent", period: "recent", dim: "time",
        /* v384 V3：模型筛选状态机/弹出层/分布展开（实例级，会话切换与 range/period 一同重置） */
        filt: (typeof spd3FilterAuto === "function" ? spd3FilterAuto() : { mode: "auto", keys: null }),
        pop: { open: false, query: "" },
        /* v479 月份导航（spec §28.1）：mon=null 当前自然月 / {y,m} 所选月（月 0 基）；
         * mpop=月历弹层开关与所示年份（与 pop 互斥）。实例级，会话切换一并复位 */
        mon: null, mpop: { open: false, y: 0 } },   // v254 双 Tab + 维度（实例级，会话切换重置）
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
      ".zu-main{overflow-x:auto;overflow-y:hidden;scrollbar-width:none;min-width:0;flex:1 1 auto;display:flex;align-items:center;gap:1px;justify-content:space-between}" +
      ".zusage-root .zu-main::-webkit-scrollbar{display:none}" +
      ".zusage-root.zu-tight .zu-main>.it{font-size:min(var(--ui-font-size,14px),max(11px,calc(var(--ui-font-size,14px) - 2px)));padding-left:4px;padding-right:4px;gap:3px}" +
      ".zusage-root.zu-tight .zu-main>.it>.ico{width:1em;height:1em}" +
      ".zusage-root.zu-narrow .it>.zu-secondary{position:absolute;left:0;visibility:hidden;pointer-events:none}" +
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
      ".zu-settings .zu-layout-reset{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 10px;border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:7px;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.05)));color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);cursor:pointer}" +
      ".zu-settings .zu-layout-reset:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.09)));color:var(--zu-ui-c-text,var(--color-foreground,#fff))}.zu-settings .zu-layout-reset svg{display:block;width:14px;height:14px}" +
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
       * 横向渐变 background-clip:text 扫光 1.4s；类名/关键帧自有命名，不依赖宿主全局类防其改版。
       * reduced-motion 停动画（与宿主一致，渐变停在可见段）。 */
      "@keyframes zu-loading-shimmer{0%{background-position:200% 0}to{background-position:-200% 0}}" +
      ".zu-live.zu-shimmer{background-image:linear-gradient(90deg,var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3)) 35%,var(--zu-ui-c-text,var(--color-foreground,#e9edf4)) 50%,var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3)) 65%);color:#0000;-webkit-text-fill-color:transparent;background-position:200% 0;background-size:200% 100%;-webkit-background-clip:text;background-clip:text;font-weight:500;animation:1.4s linear infinite zu-loading-shimmer;display:inline-block}" +
      "@media (prefers-reduced-motion:reduce){.zu-live.zu-shimmer{animation:none;background-position:50% 0}}" +
      /* v540 估算态零占宽视觉信号：不复用 .zu-shimmer（会抹掉十档色阶与 .zu-ultra 渐变），
       * 改用轻微透明度呼吸区分生成中字符估算；v576 起 reduced-motion 只停动画，估算态与普通数值面同观感（用户实报去掉下划线）。 */
      "@keyframes zu-est-pulse{0%,100%{opacity:1}50%{opacity:.72}}" +
      ".zu-live.zu-est{animation:1.8s ease-in-out infinite zu-est-pulse}" +
      "@media (prefers-reduced-motion:reduce){.zu-live.zu-est{animation:none}}" +
      ".dim{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));font-weight:400}" +
      /* 三档状态色刻意不走客户端变量（v58.1）：terminal-bright-* 是语法高亮色板，
       * 绿档在条面小字号/细进度条上发白（用户实测）；改用高对比自调档，
       * 浅色加深版在 .zu-light 组。 */
      ".ok{color:#3ecf8e}.warm{color:#f5b944}.hot{color:#ff6b57}" +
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
      ".zusage-root .zu-main>.it.zu-speed{box-sizing:border-box;width:6.6em;overflow:hidden}" +
      ".zusage-root .zu-main>.it.zu-speed:not([data-zu-speed-min='1']){padding-right:0}" +
      /* v462 左内边距 0：选择器排除药丸（:not(.zu-pill)，与下方分隔线规则同构）——药丸有底色与 12px 圆角，图标靠这
       * 7px/4px 左内边距离边缘；也不能改成「左外边距」：药丸中等/紧张档自带 4px 左内边距，外边距抵消不了。 */
      ".zusage-root:not(.zu-pill) .zu-main>.it.zu-speed:not([data-zu-speed-min='1']){padding-left:0}" +
      ".zusage-root:not(.zu-pill) .zu-main>.it.zu-speed:not([data-zu-speed-min='1'])+.sep{box-sizing:content-box;padding-left:10px;background-clip:content-box}" +
      /* 药丸无窄宽状态机：速度格档位类由 track 按卡片可用宽度升降（zuPillSpeedTierSync）；
       * 中等/紧张档自带缩字号公式与内边距（药丸条上没有 zu-tight 类）。药丸里速度格后面没有分隔线语义：
       * v459 去掉的右内边距改成右外边距（宽裕 7px、中等/紧张 4px），条内格间距不变。 */
      ".zusage-root.zu-pill .zu-main>.it.zu-speed{margin-right:7px}" +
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
       * （≤6 字符带单位）、带数量面 ≤5 字符带单位；药丸左内边距（宽裕 7px、中等/紧张 4px）吃掉余量
       * ——五字符面带单位裁尾（宽裕 -3.5px、中等 -6.5px），药丸上隐藏单位。 */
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
      "@media(prefers-reduced-motion:reduce){.zu-quota-float .zu-qseg{animation:none}}" +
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
      "@media (prefers-reduced-motion:reduce){.zu-settings-backdrop.open,.panel.zu-settings.open{animation:none}}" +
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
      ".zu-settings .zu-ep button{font:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);cursor:pointer;border-radius:7px;min-height:36px;padding:6px 12px;white-space:nowrap}.zu-settings .zu-ep-secondary{border:1px solid var(--zu-ui-c-border,var(--color-border,#666));background:transparent;color:inherit}.zu-settings .zu-ep-primary{border:1px solid var(--zu-ui-c-primary,var(--color-primary,var(--color-brand,#888)));background:var(--zu-ui-c-primary,var(--color-primary,var(--color-brand,#888)));color:var(--zu-ui-c-on-primary,var(--color-primary-foreground,#111))}" +
      ".zu-settings .zu-ep button:hover:not(:disabled){filter:brightness(1.08)}.zu-settings .zu-ep button:disabled{opacity:.5;cursor:default}.zu-settings .zu-ep-host-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:8px;max-height:260px;overflow:auto}.zu-settings .zu-ep-host-grid button{text-align:left;min-width:0;border:1px solid var(--zu-ui-c-border,var(--color-border,#666));background:transparent;color:inherit;white-space:normal;overflow-wrap:anywhere;padding:10px 12px;display:grid;gap:4px}.zu-settings .zu-ep-host-grid button[aria-pressed=true]{border-color:var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-border,#888)));background:var(--color-secondary,var(--color-card,transparent))}" +
      ".zu-settings .zu-ep-model-row{position:relative;display:flex;align-items:stretch;gap:8px;min-width:0}.zu-settings .zu-ep-model-inputwrap{position:relative;flex:1;min-width:0}.zu-settings .zu-ep-model-inputwrap input{display:block;width:100%;min-width:0}.zu-settings .zu-ep-model-row button{flex:0 0 auto}.zu-settings .zu-ep-host-status:empty,.zu-settings .zu-ep-model-status:empty{display:none}.zu-settings .zu-ep-model-status{font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));overflow-wrap:anywhere}.zu-settings .zu-ep-test-status.zu-ep-test-err{color:var(--color-error,#e5534b)}.zu-settings .zu-ep-model-list{position:absolute;top:calc(100% + 4px);left:0;right:0;z-index:3;display:flex;flex-direction:column;gap:2px;max-height:246px;overflow-y:auto;overscroll-behavior:contain;padding:4px;border:1px solid var(--zu-ui-c-border,var(--color-border,#666));border-radius:8px;background:var(--zu-ui-c-surface,var(--color-card,#1d1d1d));box-shadow:var(--zu-ui-sh-panel,0 10px 30px rgba(0,0,0,.35));scrollbar-width:thin}.zu-settings .zu-ep-model-list[hidden]{display:none}.zu-settings .zu-ep-model-list::-webkit-scrollbar{width:8px}.zu-settings .zu-ep-model-list::-webkit-scrollbar-thumb{background:var(--zu-ui-c-text-faint,var(--color-foreground-subtlest,#6b7484));border-radius:999px}.zu-settings .zu-ep-model-row .zu-ep-model-item{display:block;width:100%;min-height:0;flex:0 0 auto;margin:0;padding:6px 9px;border:0;border-radius:6px;background:none;color:var(--zu-ui-c-text,var(--color-foreground,#fff));font:inherit;font-size:var(--ui-font-size,14px);text-align:left;white-space:normal;overflow-wrap:anywhere;cursor:pointer;filter:none}.zu-settings .zu-ep-model-row .zu-ep-model-item[hidden]{display:none}.zu-settings .zu-ep-model-row .zu-ep-model-item:hover,.zu-settings .zu-ep-model-row .zu-ep-model-item.zu-ep-model-cur{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.08)))}" +
      ".zu-settings .zu-ep-allow{display:flex;align-items:flex-start;gap:10px;padding:0;margin:0}.zu-settings .zu-ep-allow>input{order:0;flex:0 0 28px;margin:2px 0 0}.zu-settings .zu-ep-allow span{flex:1;min-width:0;display:grid;gap:4px}.zu-settings .zu-ep-allow em{font-style:normal;font-weight:400;max-width:none;width:100%;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));line-height:1.5;font-size:calc(var(--ui-font-size,14px) - 2px)}.zu-settings .zu-ep-warning{padding:8px 10px;border:1px solid var(--zu-ui-c-warning,var(--color-warning,#b99445));border-radius:6px;color:var(--zu-ui-c-warning,var(--color-warning,#d3a84c));font-size:calc(var(--ui-font-size,14px) - 2px)}.zu-settings .zu-ep-remove{border:0;background:transparent;color:inherit}.zu-settings .zu-ep-hosts{min-height:32px;padding:4px 10px}.zu-settings .zu-ep select:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,var(--color-brand,#888)));outline-offset:2px}" +
      /* v521 会话上下文卡与授权对话框（prompt-enhance.md（git 历史）「会话上下文」）：子控件网格随流换行，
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
      /* 减动效组必须排在本块全部受控规则之后（同特异性源序后者胜，06:2352 既有注释同规） */
      "@media (prefers-reduced-motion:reduce){.zu-pet-lib-bar{animation:none;transition:none}.zu-pet-lib-dlg,.zu-pet-lib-card,.zu-pet-lib-btn,.zu-pet-lib-link,.zu-pet-lib-x{animation:none;transition:none}}" +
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
      ".zu-settings .zu-ec-grant{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0}.zu-settings .zu-ec-grant-state{min-width:0;overflow-wrap:anywhere}" +
      /* 「管理或撤销授权」是状态行的伴随操作，不该用表单大按钮的方框：改成轻量文字链接，与 .zu-notes-lnk 同款 */
      /* 宿主 --color-brand 在部分主题是白色，链接会与旁边状态文字撞色；继承前景色，靠下划线与 hover 区分 */
      ".zu-settings .zu-ec-grant-manage{border:0;background:none;padding:2px 0;font-size:calc(var(--ui-font-size,14px) - 2px);color:inherit;text-decoration:underline;text-underline-offset:2px;text-decoration-color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));cursor:pointer;white-space:nowrap}" +
      ".zu-settings .zu-ec-grant-manage:hover{color:var(--zu-ui-c-accent,var(--color-brand,#57c7ff))}.zu-settings .zu-ec-grant-manage:disabled{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));text-decoration:none;cursor:default;opacity:1}" +
      ".zu-ec-dlg-list{display:grid;gap:6px;margin:2px 0 10px;min-width:0}.zu-ec-dlg-row{display:flex;align-items:baseline;gap:10px;justify-content:space-between;min-width:0}.zu-ec-dlg-name{min-width:0;overflow-wrap:anywhere}.zu-ec-dlg-auth{flex:0 0 auto;font-size:var(--zu-ui-fs-sm);color:var(--zu-ui-c-warning,var(--color-warning,#b99445))}.zu-ec-dlg-auth.zu-ec-dlg-ok{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}.zu-ec-dlg-status{min-height:18px;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3))}.zu-ec-dlg-act{flex:0 0 auto;white-space:nowrap;min-height:28px;padding:2px 10px}.zu-enhance.zu-enote{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,rgba(255,255,255,.55)))}" +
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
      ".zu-settings .zu-ac-mode,.zu-settings .zu-err-mins{box-sizing:border-box;flex:0 0 auto;padding:4px 26px 4px 10px;background:var(--zu-ui-c-input,var(--color-input,transparent)) url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%239aa3b2' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\") no-repeat right 10px center;border:1px solid var(--zu-ui-c-border,var(--color-border,#666));border-radius:6px;color:var(--zu-ui-c-text,var(--color-foreground,inherit));font:inherit;font-size:calc(var(--ui-font-size,14px) - 1px);cursor:pointer;appearance:none;-webkit-appearance:none}.zu-settings .zu-ac-mode:focus,.zu-settings .zu-err-mins:focus{outline:none;border-color:var(--zu-ui-c-primary,var(--color-primary,var(--color-brand,#888)))}" +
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
      ".zu-settings .zu-settings-feedback,.zu-settings .zu-settings-contact,.zu-settings .zu-settings-relaunch,.zu-settings .zu-settings-supporters{flex:0 0 auto;font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);" +
      "color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.07)));" +
      "border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:6px;padding:3px 10px;cursor:pointer}" +
      /* v685 鸣谢与支持底栏入口：心形暖金点缀（warning 同族强调色），文字色随上组共享规则 */
      /* 底栏重启按钮的二次确认/发送中与更新区同款强调（.zu-rr-armed 由 syncUpdate 按 restartRequired 挂） */
      ".zu-settings .zu-settings-relaunch.zu-rr-armed{border-color:#ff6b57;color:#ff6b57}" +
      ".zu-settings .zu-settings-relaunch:disabled{opacity:.5;cursor:default}" +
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
      "@media (prefers-reduced-motion:reduce){.zu-rc .zu-rc-ff-prog-ind i{animation:none;width:45%}}" +
      ".zu-rc .zu-rc-ff-btns{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:9px;min-width:0}" +
      ".zu-rc .zu-rc-ff-btn{max-width:100%;white-space:normal;text-align:center;overflow-wrap:anywhere}" +
      ".zu-rc .zu-rc-ff-live{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}" +
      ".zu-rc-tip .zu-rc-ff-srow{padding-left:10px;font-size:calc(var(--ui-font-size,14px) - 3px);color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#a1a1a1));min-width:0;overflow-wrap:anywhere}" +
      /* v652 联系与支持弹窗：复用 .zu-mp-ov/.zu-mp-modal 外壳（specs/contact-support.md）——单视图双卡、
       * 196px 艺术码；≤460px 视口单列、短屏靠壳 max-height 内滚（v697：壳的高度帽改按视口留边，内滚容器是
       * .zu-cs-overview）；颜色全走语义 Token
       * （c-success/c-warning 两条强调色形态已在 GOLD_FORMS 登记）。 */
      /* v697：壳的 76vh 只约束内容盒（content-box），内容高过它时先溢进下内边距、再画出圆角框外（隔离 Chromium 实测
       * 800×400：卡片说明与导航行落在壳外 72px）；高度帽改按视口留 16px 上下边——壳是 content-box，帽要连 40px 内边距
       * 与 2px 边框一起扣（100vh − 32 − 42），内容装得下时与原先一样不滚 */
      ".zu-cs-ov .zu-mp-modal{width:min(520px,calc(100vw - 32px));padding:20px;gap:0;max-height:calc(100vh - 74px)}" +
      /* 短屏内滚落在这里：纵向 flex 子项缺省 min-height:auto 不收缩，要能缩、能滚（.zu-sup-body 同款做法） */
      ".zu-cs-overview{min-height:0;overflow-y:auto}" +
      ".zu-cs-overview[hidden]{display:none}" +   /* 作者显隐压过 UA（.zu-update-progress 同款先例） */
      ".zu-cs-sub{margin:2px 0 16px;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 2px)}" +
      ".zu-cs-cards{display:grid;grid-template-columns:1fr 1fr;gap:16px}" +
      ".zu-cs-card{position:relative;min-width:0;padding:12px 10px 13px;text-align:center;background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)));border-radius:8px}" +
      ".zu-cs-card-title{display:flex;align-items:center;justify-content:center;gap:7px;margin:0 0 11px;font-weight:600;font-size:var(--ui-font-size,14px);color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4))}" +
      ".zu-cs-ico{display:inline-flex;flex:0 0 auto}" +
      ".zu-cs-ico-contact{color:var(--zu-ui-c-success,var(--color-success,#3ccf9a))}" +
      ".zu-cs-ico-support{color:var(--zu-ui-c-warning,var(--color-warning,#e0ae76))}" +
      ".zu-cs-qrbox{width:min(196px,100%);aspect-ratio:1;margin:0 auto;min-width:0}" +
      ".zu-cs-img{display:block;width:100%;height:100%;object-fit:contain}" +
      ".zu-cs-hint{margin:10px 0 0;color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 2px);line-height:1.5}" +
      ".zu-cs-qr-fail{width:100%;height:100%;display:grid;place-content:center;gap:8px;border:1px dashed var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:6px;cursor:default}" +
      ".zu-cs-failtext{color:var(--zu-ui-c-text-subtle,var(--color-foreground-subtle,#8791a3));font-size:calc(var(--ui-font-size,14px) - 2px)}" +
      ".zu-cs-btn{display:inline-flex;align-items:center;gap:6px;padding:4px 12px;font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-text,var(--color-foreground,#e9edf4));background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.07)));border:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:6px;cursor:pointer}" +
      ".zu-cs-btn:hover{background:var(--zu-ui-c-surface-active,var(--color-menu-hover,#363636))}" +
      ".zu-cs-sr{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}" +
      ".zu-cs-ov button:focus-visible,.zu-sup-ov button:focus-visible,.zu-sup-ov input:focus-visible,.zu-sup-ov select:focus-visible{outline:2px solid var(--zu-ui-c-focus,var(--color-input-border-focused,#57c8ff));outline-offset:2px}" +
      "@media (max-width:460px){.zu-cs-cards{grid-template-columns:1fr}.zu-cs-ov .zu-mp-modal{padding:16px}.zu-cs-qrbox{margin-left:auto;margin-right:auto;width:min(196px,100%)}}" +
      /* v685 鸣谢与支持名单弹窗：复用 .zu-mp-ov/.zu-mp-modal 外壳（specs/supporters.md）——
       * 颜色全走语义 Token、头像四色低饱和双主题对（--zu-sup-av-bg/fg 内联变量由 09 分片提供）。
       * v701 方案 A+ 紧凑改版（2026-12-08 设计定稿）：名单即主体——头部压缩为标题行+一行感谢文案，
       * 五列网格固定行高、最多完整三行，超出仅名单区独立滚动；body 整体不再纵滚，头/工具栏/底栏常驻。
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
        * 名单滚动条 8px 占内容宽（478-8=470≥468 仍 5 列）。滚动区 max-height=三行整高
        * （3×78+2×14），不足三行时随内容收缩、弹窗高度自适应；overscroll-behavior:contain
        * 防滚动传递到后方设置页。 */
      ".zu-sup-scroll{--sup-cols:5;--sup-row:78px;--sup-rowgap:14px;min-height:0;flex:0 1 auto;max-height:calc(var(--sup-row)*3 + var(--sup-rowgap)*2);overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;margin:0}" +
      ".zu-sup-scroll::-webkit-scrollbar{width:8px}" +
      ".zu-sup-scroll::-webkit-scrollbar-thumb{background:var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.14)));border-radius:999px}" +
      ".zu-sup-grid{display:grid;grid-template-columns:repeat(var(--sup-cols),minmax(0,1fr));grid-auto-rows:var(--sup-row);column-gap:12px;row-gap:var(--sup-rowgap);min-width:0}" +
      /* 单元=无边框轻量网格：40 头像 +6 名 16 +2 日期 14 = 78px 行高（设计 §6.3）；最后一行不居中 */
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
      ".zu-cs-supnav{border-top:1px solid var(--zu-ui-c-border,var(--color-border,rgba(255,255,255,.09)));margin-top:15px;padding-top:9px;display:flex;justify-content:center}" +
      ".zu-cs-supnav-btn{display:inline-flex;align-items:center;gap:4px;min-height:29px;padding:3px 8px;font:inherit;font-size:calc(var(--ui-font-size,14px) - 2px);color:var(--zu-ui-c-warning,var(--color-warning,#e0ae76));background:none;border:1px solid transparent;border-radius:6px;cursor:pointer}" +
      ".zu-cs-supnav-btn:hover{background:var(--zu-ui-c-surface-hover,var(--color-hover,rgba(255,255,255,.06)))}" +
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
      "@media (prefers-reduced-motion:reduce){.zu-sup-ov *{scroll-behavior:auto!important}.zu-sup-avatar{transition:none!important}.zu-sup-refresh.zu-sup-spin svg{animation:none!important}}" +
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
      /* 减少动态偏好：关闭呼吸/闪烁/弹框动画与悬浮过渡。整组必须排在全部受控规则
       * 之后——@media 不增特异性，同特异性按源序后者胜，放前面会被后置基础规则
       * 压成死代码（v316 按钮 transition、v105 弹框 animation 均实证过）。 */
      "@media (prefers-reduced-motion:reduce){.exc,.dot,.zu-compact-dlg,.zu-compact-card{animation:none}" +
      ".it,.btn,.ttab,.panel label,.zu-compact-btn{transition:none}.zu-ext-ctx-btn,.zu-ext-ctx-btn + .zu-compact-btn{transition:none}}";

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
          sysmon: ["实时监控本机 CPU、内存和磁盘资源", "Live local CPU, memory and disk monitoring"]
        };
        var icons = {
          speed: '<path d="M13.5 2 3.5 13.5H11L10 22l10.5-12H13l.5-8z"/>',
          turn: '<path d="M5 3.5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-9l-6.5 4V5.5a2 2 0 0 1 1.5-2z"/><path d="M7.5 8.5h9m-9 4h6"/>',
          win: '<path d="M7.5 3h12a2 2 0 0 1 2 2v10M4.5 7h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H8l-5.5 2V9a2 2 0 0 1 2-2z"/>',
          today: '<rect x="3" y="4.5" width="18" height="17" rx="2.5"/><path d="M7.5 2.5v4m9-4v4M3 10h18m-13.5 4h2m5 0h2m-9 4h2m5 0h2"/>',
          proj: '<path d="M3.5 6.5a2 2 0 0 1 2-2h4.2l2 2h7.3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2z"/>',
          tools: '<path d="M14.5 2.5a6 6 0 0 0-5.6 8.1L3.3 16.2a3.2 3.2 0 0 0 4.5 4.5l5.6-5.6a6 6 0 0 0 8.1-5.6l-4.1 3-3.8-3.8 3-4.1a6 6 0 0 0-2.1-2.1z"/>',
          sub: '<circle cx="5" cy="5" r="3"/><circle cx="19" cy="8" r="3"/><circle cx="5" cy="19" r="3"/><path d="M5 8v8m0-4h9a5 5 0 0 0 5-1"/>',
          sysmon: '<rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M9 21h6m-3-4v4"/>'   // v356：与条面 sysmon 格/0 分片 SYSMON_ICONS.monitor 同 path
        };
      var result = '<div class="zu-layout-card">' +
        '<div class="zu-layout-head"><strong>' + L("状态栏项目排序与优先级", "Item order & priority") + '</strong>' +
        '<button type="button" class="zu-layout-reset" title="' + L("仅还原显示顺序与优先级，不影响显示开关等其它设置", "Restores item order and priority only; display toggles are not touched") + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>' + L("重置", "Reset") + '</button></div>' +
        '<div class="zu-layout-note">' + L("拖拽排序；空间不足时优先折叠低优先级项目，仍可通过「···」查看；也可用 ↑↓ 键盘排序。", "Drag to reorder; when space runs short, lower-priority items fold first and stay reachable under More. Arrow buttons sort with the keyboard too.") + '</div>' +
        '<div class="zu-layout-list" role="list">';
      var order = Array.isArray(state.barOrder) ? state.barOrder : Object.keys(ZU_BAR_TITLES);
      var priorities = state.barPriority || {};
      order.forEach(function (key, i) {
        if (key === "sysmon" && typeof supportsFeature === "function" && !supportsFeature("systemStatus")) return;
        var t = ZU_BAR_TITLES[key] || [key, key];
        var title = L(t[0], t[1]);
        var d = descs[key] || ["", ""];
        var prioVal = priorities[key] || "normal";
        /* v359 五区 Grid：手柄|信息组(图标+名称+说明)|显示开关或固定徽标|优先级|上下排序。
         * 名称区 label 经 for/id 与开关显式关联（点名称即切换，id 带 slot 保多实例唯一）；
         * speed 行信息组用 div（无可关联开关），固定语义收进徽标 title。 */
        result += '<div class="zu-layout-row" role="listitem" draggable="true" data-zu-layout-key="' + key + '">' +
          '<span class="zu-layout-grip" aria-hidden="true"><svg viewBox="0 0 10 16" fill="currentColor" aria-hidden="true">' +
          '<circle cx="2.5" cy="3" r="1.4"/><circle cx="7.5" cy="3" r="1.4"/>' +
          '<circle cx="2.5" cy="8" r="1.4"/><circle cx="7.5" cy="8" r="1.4"/>' +
          '<circle cx="2.5" cy="13" r="1.4"/><circle cx="7.5" cy="13" r="1.4"/></svg></span>' +
          (key === "speed"
            ? '<div class="zu-layout-info" title="' + title + L("：", ": ") + L(d[0], d[1]) + '">'
            : '<label class="zu-layout-info" for="zu-show-' + slot + '-' + key + '" title="' + title + L("：", ": ") + L(d[0], d[1]) + '">') +
          '<span class="zu-layout-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + (icons[key] || "") + '</svg></span>' +
          '<span class="zu-layout-name"><b>' + title + '</b><small>' + L(d[0], d[1]) + '</small></span></' + (key === "speed" ? "div" : "label") + '>' +
          (key === "speed"
            ? '<span class="zu-layout-fixed" title="' + L("始终显示：有有效速度数据即保留，空间不足时最后折叠", "Always shown: kept whenever a live speed sample exists; folded last when space runs out") + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8h.01M12 11v5"/></svg>' + L("固定", "Fixed") + '</span>'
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
      });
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
      settingRow('<input type="checkbox" class="zu-tip-click">', L("点击激活悬浮窗口", "Click to open popups"), L("开启后状态条统计卡与子代理面板改为点击才打开（再点同一格、按 Escape、点击空白处或移出条面收起）；关闭时按下方「悬停显示延迟」悬停显示。键盘 Tab 聚焦两种模式下都即时打开。默认关闭。", "On: bar stat cards and the sub-agent panel open on click only (click the same cell again, press Escape, click blank space or move off the bar to close); off: they show on hover after the delay set below. Keyboard Tab focus opens immediately in both modes. Off by default.")) +
      settingRow('<select class="zu-tip-hover-ms" aria-label="' + L("悬停显示延迟", "Hover popup delay") + '"><option value="100">' + L("100 毫秒", "100 ms") + '</option><option value="500">' + L("500 毫秒（默认）", "500 ms (default)") + '</option><option value="1000">' + L("1000 毫秒", "1000 ms") + '</option><option value="1500">' + L("1500 毫秒", "1500 ms") + '</option><option value="2000">' + L("2000 毫秒", "2000 ms") + '</option></select>', L("悬停显示延迟", "Hover popup delay"), L("鼠标停在格子上满该时长才弹出悬停明细，快速划过不再误触发。默认 500 毫秒，可选 100/500/1000/1500/2000。条面统计格与子代理预览、工具行的 Git/额度/重置卡/增强记录/系统状态/速率 chip、消息流内的子代理速率、工作流卡与状态面板行提示同受此门槛；键盘 Tab 聚焦不受影响。", "The tooltip opens only after the pointer rests this long, so sweeping past no longer triggers it. Default 500 ms; options are 100/500/1000/1500/2000. Covers the bar stat cells and sub-agent preview, the toolbar Git/quota/reset/enhance/system/speed chips, and the in-flow sub-agent rate, workflow-card and status-panel-row hints; keyboard Tab focus is unaffected.")) +
      /* v179 自动压缩阈值注入 → v188 按验收反馈简化：只留百分比（留空=跟随引擎默认），
         开关默认开（主进程 auto_compact_patch 缺省开）；标题带「上下文」限定。 */
      (zuFeatOn("autoCompactThreshold") ?
      settingRow('<input type="checkbox" class="zu-ac-enable">', L("自动压缩上下文阈值注入", "Auto-compact context threshold injection"), L("给客户端引擎打补丁，把「到达阈值自动压缩上下文」的触发点改为可配置（引擎内置约在窗口 83% 处）。默认开启；补丁按引擎版本白名单注入，不支持的版本自动跳过并提示，关闭开关即还原引擎。开关对新会话生效；下方数值改完即生效（留空=跟随引擎默认）。只影响桌面客户端内置引擎，终端 CLI 不受影响。", "Patches the client engine so the auto-compact trigger point becomes configurable (the built-in engine fires around 83% of the window). On by default; patching is allow-listed per engine build, unsupported builds are skipped with a notice, and turning the switch off restores the engine. New sessions pick up the patch; the value below applies immediately (leave empty to follow the engine default). Only the desktop client's built-in engine is affected; the terminal CLI is not.")) +
      settingRow('<span class="zu-ac-pair"><select class="zu-ac-mode" aria-label="' + L("阈值模式", "Threshold mode") + '"><option value="percent">' + L("百分比（%）", "Percent (%)") + '</option><option value="tokens">' + L("Token 数", "Tokens") + '</option></select><input type="text" class="zu-ac-value" inputmode="numeric" aria-label="' + L("压缩上下文阈值数值", "Context compaction threshold value") + '" placeholder="' + L("留空=跟随引擎默认", "Empty = engine default") + '"></span>', L("压缩上下文阈值", "Context compaction threshold"), L("百分比取 30-99（占总窗口）；Token 数取 ≥100k，支持 k/M 后缀（如 300k=300,000 token，窗口更小的模型不会提前压缩）；留空=跟随引擎默认。任何形式都会被钳到不早于有效窗口的 1%，避免连环压缩。切换模式按当前会话窗口自动换算（未知按 100 万）。", "Percent: 30-99 of the full window. Tokens: at least 100k, k/M suffix allowed (e.g. 300k = 300,000 tokens; models with smaller windows won't compact early). Empty = engine default. Any form is clamped to no earlier than 1% of the effective window to prevent compaction loops. Switching modes converts the value using the current session window (1,000,000 if unknown).")) +
      '<div class="zu-ac-status" role="status"></div>' : "") +
      /* 万/亿开关只在中文界面出现（英文始终 K/M/B，见 fmt），因此文案不走 L() */
      (state.lang === "en" ? "" : settingRow('<input type="checkbox" class="zu-cn-num">', "中文单位（万/亿）", "token 数量以万/亿显示，默认开启")) +
      settingRow('<input type="checkbox" class="zu-force-kmb">', L("强制 K/M/B 单位", "Force K/M/B units"), L("token 数量使用 K/M/B，默认关闭；不影响请求数和 Git 计数。", "Use K/M/B for token amounts; off by default. Request and Git counts are unaffected.")) +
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
        : L("AI 回复完成且输入框为空时，自动在输入框内以幽灵文本预测下一条提示词（按 Tab 填入，Esc 隐藏）。复用下方增强模型配置，默认开启。", "When the AI finishes replying and the input box is empty, predicts your next prompt as ghost text inside the composer (Tab to accept, Esc to dismiss). Reuses the enhance model settings below. On by default.")) +
      '</div>' +
      /* v521 会话上下文卡（issue #553；prompt-enhance.md（git 历史）「会话上下文」）：总开关卡之后、配置来源之前。
       * 开启后才显示子控件；控件变更即时保存（enhance-context-save，pending → 确认/回滚，主开关同款）；
       * 授权状态行与「管理或撤销授权」由 09/11 分片驱动（授权状态为 30s 节流的纯 IPC 查询）。 */
      '<div class="zu-settings-card zu-ec-card">' +
      settingRow('<input type="checkbox" class="zu-ec-toggle">', L("携带近期会话上下文", "Include recent conversation context"), L("增强时读取当前会话最近的正式用户与助手消息，帮助模型理解草稿中的指代；只随增强请求发送，不用于其他用途。默认关闭。", "Reads the recent user and assistant messages of this conversation when enhancing, so the model can resolve references in your draft. Sent only with the enhance request and used for nothing else. Off by default.")) +
      '<div class="zu-ec-body" hidden>' +
      '<div class="zu-ec-fields">' +
      '<label class="zu-ep-field">' + L("历史对话轮数", "History turns") + '<select class="zu-ec-turns" aria-label="' + L("历史对话轮数", "History turns") + '"><option value="1">' + L("最近 1 轮", "Last 1 turn") + '</option><option value="3">' + L("最近 3 轮", "Last 3 turns") + '</option><option value="5">' + L("最近 5 轮", "Last 5 turns") + '</option><option value="10">' + L("最近 10 轮", "Last 10 turns") + '</option></select></label>' +
      '<label class="zu-ep-field">' + L("上下文长度上限", "Context length cap") + '<select class="zu-ec-chars" aria-label="' + L("上下文长度上限", "Context length cap") + '"><option value="4000">' + L("4,000 字符", "4,000 chars") + '</option><option value="8000">' + L("8,000 字符", "8,000 chars") + '</option><option value="12000">' + L("12,000 字符", "12,000 chars") + '</option><option value="20000">' + L("20,000 字符", "20,000 chars") + '</option></select></label>' +
      '</div>' +
      '<label class="zu-ep-allow"><input type="checkbox" class="zu-ec-fallback"><span>' + L("读取失败时允许仅增强草稿", "Allow draft-only fallback when reading fails") + '<em>' + L("勾选：无法读取近期会话或超出预算时，仅发送草稿完成增强并在按钮上提示；不勾选：直接取消本次增强。任何情况下不会静默发送。", "When checked, enhancement continues with the draft only when recent history cannot be read or exceeds the budget, with a notice on the button. When unchecked, the enhancement is cancelled instead. Nothing is ever sent silently.") + '</em></span></label>' +
      '<div class="zu-ec-grant"><span class="zu-ec-grant-state" role="status"></span><button type="button" class="zu-ec-grant-manage">' + L("管理或撤销授权", "Manage or revoke consent") + '</button></div>' +
      '<div class="pnote">' + L("近期对话将发送至实际增强供应商，可能包含敏感信息并增加消耗。读取范围仅限当前会话的正式用户与助手消息，不含工具日志、项目文件、记忆与附件正文；不会自动脱敏。", "The recent conversation is sent to the actual enhancement provider and may include sensitive content and extra cost. Only formal user and assistant messages of this conversation are read — never tool logs, project files, memories or attachment bodies; nothing is sanitized automatically.") + '</div>' +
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
      settingRow('<input type="checkbox" class="zu-ev-speed">', L("事件归约器实时速度", "Event-reducer live speed"), L("实验性（RaxBox Foundation S05/S07）：开启后，生成中的速度估算改从事件归约器读取（同一快照流经最小事件归约，不引入新请求或后台任务）；关闭或归约器无实时速率时与现状完全一致。默认关闭，需要重新绑定会话（切换会话）后生效。", "Experimental (RaxBox Foundation S05/S07): when on, the in-progress speed estimate is read from an event reducer (same snapshot stream via minimal event reduction; no new requests or background tasks); when off — or when the reducer has no live rate — behavior is identical to today. Off by default; takes effect after the session store rebinds (e.g. switching sessions).")) +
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
      /* v613 排查弹框（v618 重做为统计详情同款模态卡）：自动核销事件环（主进程内存 30 条，随额度视图下发）；
         背板 fixed 居中，× / 遮罩关闭；时间到秒，核销成功行附重置前/后剩余。v618 曾丢本闭合：
         参数卡未关导致弹框与后续行全嵌进 .zu-auto-reset-params（置灰/pointer-events 连坐） */
      '<div class="zu-arc-logdlg" hidden><div class="zu-arc-logcard" role="dialog" aria-modal="true" aria-label="' + L("自动核销记录", "Auto-use log") + '">' +
      '<div class="zu-arc-loghead"><span class="zu-arc-logico"></span>' +
      '<span class="zu-arc-logttl">' + L("自动核销记录", "Auto-use log") + '</span><span class="zu-arc-logsub">' + L("最近 30 条", "Last 30 entries") + '</span>' +
      '<button type="button" class="zu-arc-logdlg-close" aria-label="' + L("关闭", "Close") + '">\u00d7</button></div>' +
      '<div class="zu-arc-logscroll"><table class="zu-arc-logtbl"><thead><tr><th>' + L("时间", "Time") + '</th><th>' + L("事件", "Event") + '</th><th>' + L("说明", "Detail") + "</th></tr></thead><tbody></tbody></table>" +
      '<div class="zu-arc-logempty" hidden>' + L("暂无记录。", "No entries yet.") + "</div></div>" +
      '<div class="zu-arc-logfoot">' + L("记录仅存本机内存（最多 30 条），重启清零。", "Entries live in memory only (up to 30) and clear on restart.") + "</div>" +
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
      settingRow('<input type="checkbox" class="zu-cmp-ann">', L("压缩分隔线统计", "Compaction divider stats"), L("切换后立即生效：关闭会摘除时间线「上下文已压缩」分隔线上的统计标注，开启会按本地记录补回。下一次提问沿用该设置；历史分隔线与本地库不重算。", "Takes effect immediately: off removes the stats appended to the timeline's compaction dividers; on restores them from local records. Applies to the next prompt; historical dividers and the local database are not recalculated.")) +
      '</div></section>' +
      (zuFeatOn("planQuota") ? '<section class="zu-settings-section" data-sec="quota"' + secOpen("quota") + '><div class="cap">' + L("套餐额度", "Plan quota") + '</div><div class="zu-settings-card">' +
      settingRow('<input type="checkbox" class="zu-quota-enable">', L("显示套餐额度", "Show plan quota"), L("显示账号级套餐用量与重置时间。默认开启，关闭即停止查询。点击额度可立即刷新。", "Show account-level plan usage and reset times. On by default. Turning it off stops quota queries. Click the quota display to refresh.")) +
      settingRow('<select class="zu-quota-select zu-quota-display"><option value="inline">' + L("输入框工具栏", "Composer toolbar") + '</option><option value="floating">' + L("浮窗", "Floating panel") + '</option></select>', L("显示位置", "Placement"), L("浮窗默认在输入框右上方，可拖动。", "The floating panel starts above the top-right corner of the composer and can be dragged.")) +
      settingRow('<select class="zu-quota-select zu-quota-float-style"><option value="battery">' + L("电池", "Battery") + '</option><option value="bar">' + L("横向进度条", "Progress bar") + '</option><option value="segments">' + L("分段进度条", "Segmented bar") + '</option></select>', L("浮窗样式", "Floating style"), L("进度条显示各额度周期的剩余比例。", "Bars show the percentage remaining in each quota window.")) +
      settingRow('<select class="zu-quota-select zu-quota-float-source"><option value="">' + L("跟随当前套餐", "Follow current plan") + '</option></select>', L("浮窗额度来源", "Floating quota source"), L("跟随输入框的当前套餐，或固定显示可用或已配置的额度源。", "Follow the composer’s current plan or select an available or configured quota source.")) +
      settingRow('<input type="checkbox" class="zu-quota-remain">', L("工具栏显示剩余额度", "Show remaining quota in the toolbar"), L("工具栏默认显示已用比例，开启后显示剩余比例。浮窗始终显示剩余比例。", "The toolbar shows the used percentage by default. Turn this on to show what remains. The floating panel always shows the remaining percentage.")) +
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
      '<button type="button" class="zu-settings-contact">' + L("联系与支持", "Contact & Support") + '</button>' +
      /* 鸣谢与支持（v685）：移动远控页不渲染（TEST-MATRIX IPC02「非支持 capability 不暴露不可用控制」；
       * 桌面旧主进程仍渲染入口、点开走 UNAVAILABLE 视图）。行级 mobileMode 门与 v583 分区隐藏同款。 */
      /* 底栏入口纯文本（2026-12-08 用户指定：去掉心形图标） */
      ((typeof mobileMode !== "undefined" && mobileMode) ? "" : '<button type="button" class="zu-settings-supporters">' + L("鸣谢与支持", "Supporters") + '</button>') +
      '<button type="button" class="zu-settings-feedback">' + L("反馈问题", "Report an issue") + '</button></div>';
      panel.querySelectorAll('input[name=zu-lang]').forEach(function (r) {
        r.checked = state.lang === r.value;
      });
      panel.querySelectorAll('.zu-theme-choice').forEach(function (r) {
        r.checked = state.theme === r.value;
      });
      panel.querySelectorAll('.zu-just-choice').forEach(function (r) {
        r.checked = state.barJust === r.value;
      });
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
      panel.querySelector(".zu-settings-body").scrollTop = scrollTop;
      if (panel.setAttribute) panel.setAttribute("aria-label", L("状态条设置", "Status bar settings"));
      syncSettingsScroll();
    }
    function syncSettingsScroll() {
      if (typeof sysmonWantRecalc === "function") sysmonWantRecalc();   // 合并自原重复的 panel scroll 监听（满足 CV-03 监听预算，签名去重幂等）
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
    /* v384 V3 模型筛选交互：chips/弹出层/展开按钮统一 pointerdown 先行（同 v263 Tab
     * 纪律，防重建吞 click）；筛选动作是 toggle（非同值幂等），click 委托只认键盘
     * 路径（e.detail===0），鼠标路径由 pointerdown 独占防双路径来回翻转。
     * 未筛选模型池读 SPD3_POOL（wire 分片每次重建写入的模块级侧信道）。 */
    function spd3Activate(e) {
      if (!speedSel || typeof spd3FilterToggle !== "function" || typeof speedRebuildNow !== "function") return false;
      var el = e.target && e.target.closest ? e.target.closest(
        ".zu-sv3-chip,.zu-sv3-chip-more,[data-sv3-fopen],.zu-sv3-fpop-row,[data-sv3-all],[data-sv3-none],[data-sv3-reset],[data-sv3-act]," +
        "[data-sv3-mnav],[data-sv3-mlabel],[data-sv3-mpick],[data-sv3-myear]") : null;   /* v390：fsearch 退役，入口=+N/「模型筛选」标签（fopen）；v391+：分布表恒展开，data-sv3-more 折叠链退役；v479：月份导航四类元素 */
      if (!el) return false;
      /* v479（spec §28.5）月份导航动作（前后切月/开关月历弹层/选月/切年）：状态机在 wire
       * 的 spd3MonthAct 单点实现，01 精简链共用；本链负责重建、弹层锚定与焦点归位。
       * 无动作（边界外）吞掉事件不重建。 */
      if (typeof spd3MonthHit === "function" && spd3MonthHit(el)) {
        var mAct6 = spd3MonthAct(speedSel, el, (typeof SPD3_MON !== "undefined" ? SPD3_MON : null));
        if (!mAct6) return true;
        if (mAct6 === "open") spd3MonthAnchor(speedSel.mpop, el, tip.querySelector(".zu-sv3-root"));
        speedChartHover = -1; speedInteractAt = Date.now();
        speedRebuildNow();
        /* 焦点归位只走键盘路径（click 且 e.detail===0）：指针按下触发的重建后焦点留不住
         * 卡内（见 wire spd3MonthFocus 注释），不白费一次聚焦 */
        if (e.type !== "pointerdown") spd3MonthFocus(tip, mAct6);
        return true;
      }
      if (!speedSel.filt) speedSel.filt = (typeof spd3FilterAuto === "function") ? spd3FilterAuto() : { mode: "auto", keys: null };
      if (!speedSel.pop) speedSel.pop = { open: false, query: "" };
      var key = el.getAttribute("data-k");
      if (key && (el.classList.contains("zu-sv3-chip") || el.classList.contains("zu-sv3-fpop-row"))) {
        spd3FilterToggle(speedSel.filt, key);
      } else if (el.classList.contains("zu-sv3-fsearch")) {
        speedSel.pop.open = !speedSel.pop.open;   /* v390 兼容分支：按钮已退役，防旧缓存帧 */
      } else if (el.hasAttribute("data-sv3-fopen")) {
        /* v390 §14.1：+N/「模型筛选」标签打开面板；动态锚定 fpop 顶到 fbar 底+8
         * （字号缩放安全，替代静态 top 估算） */
        speedSel.pop.open = !speedSel.pop.open;
        if (speedSel.pop.open) {
          /* v479（spec §28.5）：与月历弹层互斥（双向）——键盘路径（Enter→click 委托）
           * 不经 pointerdown，spd3MonthOutside 兜不到，这里镜像补收（01 链同款） */
          if (speedSel.mpop) speedSel.mpop.open = false;
          var fb6 = tip.querySelector(".zu-sv3-fbar"), rt6 = tip.querySelector(".zu-sv3-root");
          if (fb6 && rt6) speedSel.pop.top = Math.round(fb6.getBoundingClientRect().bottom - rt6.getBoundingClientRect().top + 8);
        }
      } else if (el.hasAttribute("data-sv3-all")) {
        /* v384 B2：SPD3_POOL 是对象数组，「全选」必须取 key 串（红队实测：对象入 keys
         * 会被 String() 成 "[object Object]"，全选退化成清空且签名坍缩） */
        spd3FilterOnly(speedSel.filt, (typeof SPD3_POOL !== "undefined" && SPD3_POOL || []).map(function (pm) { return pm.key; }));
      } else if (el.hasAttribute("data-sv3-act")) {
        /* v387 §11.4：空态恢复动作（view 空态页按钮，真实生效） */
        var act6 = el.getAttribute("data-sv3-act");
        if (act6 === "clear-filter") spd3FilterAll(speedSel.filt);
        else if (act6 === "all-time") {
          speedSel.period = "all";
          if (speedSel.pop) speedSel.pop.open = false;
        } else return false;
      } else if (el.hasAttribute("data-sv3-none")) {
        spd3FilterOnly(speedSel.filt, []);
      } else if (el.hasAttribute("data-sv3-reset")) {
        spd3FilterAll(speedSel.filt);
      } else return false;
      if (!speedSel.pop.open) speedSel.pop.query = "";
      speedChartHover = -1; speedInteractAt = Date.now();
      speedRebuildNow();
      /* v384 M2：弹层刚打开（或重编后）焦点移入搜索框——rebuild 同步完成，节点必在 */
      if (speedSel.pop.open) {
        var fi3 = tip.querySelector(".zu-sv3-fpop-input");
        if (fi3 && fi3.focus) fi3.focus();
      }
      return true;
    }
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
      if (typeof spd3MonthOutside === "function" && spd3MonthOutside(speedSel, e.target)) speedRebuildNow();
      /* v489（spec §14.1）：筛选弹层同款「点外即收」——按下点在弹层与 fopen 入口之外先收
       * 弹层并重绘；入口按钮豁免（toggle 分支自己收，避免外点+toggle 双翻转回打开） */
      if (typeof spd3PopOutside === "function" && spd3PopOutside(speedSel, e.target)) speedRebuildNow();
      if (projTipTabActivate(e)) return;
      if (projTipMoreActivate(e)) return;
      if (spd3Activate(e)) return;   /* v384 V3：筛选 chips/弹出层/展开按钮 pointerdown 先行 */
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
      if (e.detail === 0 && spd3Activate(e)) return;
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
      /* v479（spec §28.5）：月历弹层与筛选弹层同层（互斥，一次只有一个开着），焦点归还月份文字按钮 */
      if (speedSel && speedSel.mpop && speedSel.mpop.open) {
        speedSel.mpop.open = false;
        speedRebuildNow();
        if (typeof spd3MonthFocus === "function") spd3MonthFocus(tip, "close");
        return;
      }
      /* v384 V3：筛选弹出层最先收（Esc 分层：弹出层→档位说明→费用→关卡），焦点归还搜索按钮 */
      if (speedSel && speedSel.pop && speedSel.pop.open) {
        speedSel.pop.open = false; speedSel.pop.query = "";
        speedRebuildNow();
        var fsBtn = tip.querySelector("[data-sv3-fopen]");   /* v390：归还 fsearch 退役后的现役触发按钮 */
        if (fsBtn && fsBtn.focus) fsBtn.focus();
        return;
      }
      /* v703：范围说明轻弹层优先收起（不关闭主统计卡）；v641：图表选中态次之 */
      if (typeof statScopeEsc === "function" && statScopeEsc()) return;
      if (typeof statChartEscSelect === "function" && statChartEscSelect()) return;
      if (spdLegendTip.style.display === "block") { spdLegendTipHide(); return; }
      if (fxTip.style.display === "block") { hideFxTip(); return; }
      var back = tipFor;
      hideTip(true, "escape");
      restoringFocus = true;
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
    /* v384 V3 筛选弹出层搜索：input 委托挂 tip 本体（随 tip.remove() 消亡）。只重渲染
     * 弹出层并回填焦点/光标——整卡重编会销毁 input 节点丢焦点；全卡签名不动，下一次
     * 完整重编（悬停/帧刷新）自然携带最新 query。 */
    tip.addEventListener("input", function (e) {
      var inp = e.target && e.target.classList && e.target.classList.contains("zu-sv3-fpop-input") ? e.target : null;
      if (!inp || !speedSel || !speedSel.pop) return;
      speedSel.pop.query = inp.value || "";
      var pop = inp.closest(".zu-sv3-fpop");
      if (pop && typeof spd3FilterPopHTML === "function") {
        var pool3 = (typeof SPD3_POOL !== "undefined" && SPD3_POOL) || [];
        pop.innerHTML = spd3FilterPopHTML(pool3, speedSel.filt, speedSel.pop.query);
        var ni3 = pop.querySelector(".zu-sv3-fpop-input");
        if (ni3) {
          ni3.value = speedSel.pop.query;
          if (ni3.focus) ni3.focus();
          try { ni3.setSelectionRange(ni3.value.length, ni3.value.length); } catch (_) { }
        }
      }
    });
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
      if (!e || e.key !== LS.updSeen) return;
      instances.forEach(function (inst) { try { inst.syncUpdate(); } catch (e) { } });
    });

