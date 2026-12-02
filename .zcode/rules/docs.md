# 文档、本地化与宣传物料规则

适用路径：`README.md`、`README.zh-CN.md`、`README.en.md`、`docs/`（user-guide、maintaining、features、design-notes、quota-support-audit、promo、tour、ui）、三份 README 的市场/Topics 元信息、`docs/promo/`、`docs/tour/`。

## 1. 文档对应关系

- `README.md` 与 `README.zh-CN.md` 保持一致（中英标题按节一一对齐，人工核对纪律）；`README.en.md` 在功能、限制、安装、发布范围上对应，可链接中文详细文档但要标明语言。
- 标点与结构是稳定契约不做迁移：正文 ASCII 直引号、UI 标签「」、英文破折号保留；README 章节结构已多轮定稿，不重排。
- 配置键、默认值、协议、兼容性变更时同步 `config.example.json`、相关 README、user-guide、插件 README/命令/hooks/技能；设计或发布链变化同时核对 maintaining/设计文档。JSON 示例不含注释，路径占位须说明替换；检查仓库相对链接、标题锚点与示例可解析。
- 文档中不写死会漂移的数字（测试用例数、清单长度、版本清单）；要写数字须由实测对账（验证代理抓过 13≠15）。
- 客户端升级登记新桥版本时，同步文档中的版本列表（README×3 / user-guide / 插件 README）；user-guide 的「核对 YYYY-MM-DD：vX.Y.Z」标注随每次发版递增。
- `docs/user-guide.md#远程会话` 等锚点被 AGENTS/README 引用，改标题先查反向引用。
- `docs/ui/DESIGN.md` 是设计系统的**入口与操作指南**，不是第二份规范：契约只写在 `specs/ui-design-system.md`，两处冲突以规格与源码为准并回头修它；组件清单、数字与债务都指向规格或 `docs/ui/MIGRATION-STATUS.md`，不复制。`docs/ui/ui-lab.html` 是 `scripts/ui_lab_build.py` 的生成物（手写源在 `docs/ui/src/`），不手改；`docs/ui/` 里的相对链接由 `tests/test_ui_lab_build.py` 核对。

## 2. 文案纪律

- 宣传与功能文档文案禁用「实时」（数据为入库后计算或字符增量估算，不是逐字流式）；禁「精准校准 / 彻底解决 / 绝不」类强断言、无分母命中率、演示数据当真实指标。
- 差异化卖点=上下文占比 + 中英双语 + 首屏截图三条守住，不拼竞品功能清单。
- 逐问速率行两种形态的标签——富文本（`token_rate.py format_turn_line`）与占位行（`turn-stats.js format`）——跟随 ⚙ 语言（渲染端 `zusage3.lang` 经 turn-text 请求的 `lang` 由主桥以 `--lang en` 转达，规格见 [specs/turn-text-cost-and-format.md](../../specs/turn-text-cost-and-format.md) 语言节）；英文用词与浮层英文词典、`rateTipHTML` 说明卡同词，新增或改动统计行文案时两种语言一起改。`overlay.js` 与速率行都可在布景页 `localStorage.setItem("zusage3.lang","en")` 取真实英文文案，不手写翻译；v543 之前拍的英文宣传图里速率行是手写演示文案，重拍时换成真实输出。
- 市场条目保留 `description_i18n`；门面显示名「速度状态栏」与市场 UI 显示的 slug 派生名（"ZCode Token Usage Statusbar"）不一致**刻意保留**——slug、市场名、命令、配置键、仓库/安装指引里的英文名都不擅改（受插件市场 UI 名约束，真改是破坏性工程）。README 安装指引中的英文名是市场实际显示名，不能翻译。
- **README 安装文案必须自包含**（`tests/test_install_prompt_contract.py` 锁定）：宿主不提供单独的 `zcode` 命令，也不给代理任何「怎么装插件」的指引（引擎里没有面向模型的添加市场说明，`SearchPlugins`/`SuggestPluginInstall` 只覆盖官方市场，本插件不在其中），代理只能靠文案本身。只给地址、或只说「执行 /install-overlay」时，代理得自己摸索调用方式（插件刚装好时当前会话里还没有这条命令）。文案须写明：命令行调用方式（`ELECTRON_RUN_AS_NODE=1` + ZCode 可执行文件 + `resources/glm/zcode.cjs`）、两条 `plugins` 子命令及 `--json`、GitHub 失败自动换带 `.git` 的 GitCode 地址、安装器脚本的调用路径（`installPath` 取自安装输出）、完全退出的重启措辞与失败时原样转述。改文案里的命令后跑 `python3 -B tests/install-prompt-smoke.py`（macOS，联网）确认全新环境仍装得上；这三步之外不要塞进与安装无关的内容。
- GitHub 默认仓库搜索只匹配 name+description+topics（README 需 `in:readme`）——辨识度关键词写 Description/Topics 而非正文堆同义词；topics ≤20、仅小写字母数字连字符、≤50 字符、不加竞品名不凑满。远端写入（Description/Topics/README）后 `gh api` 回读确认。

## 3. 宣传图与 tour 截图（docs/promo、docs/tour）

- 产品截图一律走 HTML 布景 + 真实 `overlay.js` 渲染 + Playwright 导出（`docs/promo/shoot.py [html] [out] [w] [h] [hover序号|none]`，本机缺 chromium 时回退 `channel="chrome"`）；shoot 内置 CHECK_JS 自检，`problems:[]` 全清零是唯一验收标准（overflowPx=0、内容未被收缩隐藏等）。
- `docs/promo/icon.webp` 是市场条目 icon 的 URL 载体（marketplace.json 经 jsdelivr `@main` 引用该路径），**路径与文件名冻结**：改名/移动/删除会让全部已分发渠道清单的图标在 CDN 缓存过期后 404；确需换图只覆盖文件内容，不换路径。
- 布景页必须复刻真实 DOM 形态：工具行容器加宿主同款 group 类让挂载原生生效（手动伪造挂载类会被对账打回）；不留真实效果中不存在的 CSS；条面选择器与当前 overlay 的实际类名一致（旧 id 选择器静默返回 0 节点，不报错）；挂靠卡片不得用 `opacity<0.1` 隐藏（幽灵判定会不挂条），用透明背景方案。
- 改 overlay 挂载/外观/单位/文案（万/亿、时间行、面板结构）后主动重渲染 promo 四图与 tour 全套；判断图过期不能只看 mtime，要核对选择器与条面 DOM 是否对得上（tour 的 shoot 失配是静默失败不抛错）。tour 重拍：`python3 -m http.server 8799` + `uv run --with playwright python docs/tour/shoot.py`。shoot 的等待选择器点名具体节点（如 `#zusage-tip`）：泛类名 `.tip` 会先匹配到 `display:none` 的隐藏 tooltip，item 全部 WAIT_FAIL 超时（截图仍出、却没等到真正目标）。
- 布局排查写一次性 Playwright inspect 脚本量 `getBoundingClientRect`，别反复截图猜参数；「先判断存在再配对」的列表用 {name,rect} 结构一起过滤（平行数组下标错位）。
- 窄窗触发的收缩+渐隐是真实行为不是回归；宣传图不得展示降级态，文案变宽（英文/万/亿）须重排布景宽度。`#poster` 区块不进任何已发布图片。社交文案在 `docs/promo/social-copy.md`；市场地址/插件名各图保持一致。

## 4. 文档核对要点（改到对应领域时核对）

- 命令说明统一使用裸命令（`/usage`、`/install-overlay`、`/uninstall-overlay`），命令**不加插件名前缀**——引擎按命令文件名注册，带 `zcode-token-usage-statusbar:` 前缀的写法是 not-found（smoke 对真实引擎断言过；带插件名的是技能命名空间与 MCP 工具全名，不是命令）；根 `usage.command.md` 与插件 `commands/usage.md` 保持取数顺序与回退说明同步。
- `docs/design-notes.md` 的速度两态口径（完成态会话均 `avg_tps`、最近一轮进 Tooltip）、`scope=current`（选数据库最近活跃会话，30 分钟仅判 active/idle）及常驻 `zusage.py serve` 进程表述须与源码一致。
- 网络说明须区分本地 SQLite 只读统计与额度/重置卡、预估费用价表汇率同步、插件更新/更新日志及远端 SSH/WSL 查询，不笼统宣称全局“不联网”。核对时结合源码/契约测试，不顺手改业务逻辑或宣称正式渠道已有 main 功能。
