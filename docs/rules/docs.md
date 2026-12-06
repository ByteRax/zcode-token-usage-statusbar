# 文档、本地化与宣传物料规则
适用路径：`README.md`、`README.zh-CN.md`、`README.en.md`、`docs/`（user-guide、maintaining、features、design-notes、quota-support-audit、promo、tour、ui）、三份 README 的市场与 Topics 元信息。

## 1. 文档对应关系
- README 标点（ASCII 引号/「」/破折号）与章节结构是定稿契约，不重排不迁移。
- 登记新桥版本或发版时同步文档里的版本列表与 user-guide 的「核对 YYYY-MM-DD：vX.Y.Z」标注（三份 README、user-guide、插件 README）。
- `docs/design-notes.md` 的速度两态口径（完成态会话均、最近一轮进 Tooltip）、`scope=current`（选数据库最近活跃会话，30 分钟只判 active/idle）及常驻 `zusage.py serve` 的表述须与源码一致，口径以 [overlay-ui.md](overlay-ui.md) §5 为准。
- `docs/ui/DESIGN.md` 只是入口与操作指南；设计系统契约以 `src/overlay/00-ui-*.js` 与规则锁测试为准，冲突时回头修文档。

## 2. 文案纪律
- 新增或改动统计行文案时两种语言一起改：英文用词与浮层英文词典、`rateTipHTML` 说明卡同词，不手写翻译（布景页 `localStorage.setItem("zusage3.lang","en")` 可取真实英文文案）。
- 卖点只守三条：上下文占比、中英双语、首屏截图；不拼竞品清单。「速度状态栏」与 slug 派生英文名不一致是刻意保留（受市场 UI 名约束）；README 安装指引里的英文名是市场实际显示名，不翻译。
- 改底层安装命令行契约后，视需要跑 `python3 -B tests/install-prompt-smoke.py`（macOS、联网）确认实机安装链路可用。
- GitHub topics 只存在于远端：至多 20 个、仅小写字母数字与连字符、每条至多 50 字符、不加竞品名。远端写入（Description/Topics/README）后用 `gh api` 回读确认。
- 辨识度关键词写进 Description/Topics（GitHub 默认搜索只匹配 name、description、topics），不在 README 正文堆同义词。

## 3. 宣传图与 tour 截图（docs/promo、docs/tour）
- tour 重拍：`python3 -m http.server 8799` ＋ `uv run --with playwright python docs/tour/shoot.py`。改 overlay 的挂载、外观、单位或文案后，主动重渲染 promo 四图与 tour 全套。
- 布景复刻真实 DOM：宿主同款 group 类、与 overlay 实际一致的类名选择器、不留真实效果中不存在的 CSS；藏卡片用透明背景，不用 opacity。
- 图是否过期看布景选择器与条面 DOM 对不对得上，不看 mtime（tour 的 shoot 失配是静默失败、不抛错）；shoot 的等待选择器点名具体节点（如 `#zusage-tip`），泛类名会先匹配到隐藏的 tooltip 而全部超时。
- 布局排查写一次性 Playwright inspect 脚本量 `getBoundingClientRect`，别反复截图猜参数；「先判断存在再配对」的列表用 {name,rect} 结构一起过滤，不用平行数组。
- `#poster` 区块不进任何已发布图片；市场地址/插件名各图保持一致；社交文案在 `docs/promo/social-copy.md`。

## 4. 文档核对要点（改到对应领域时核对）
- 带插件名前缀的写法是技能命名空间与 MCP 工具全名，不是命令。
- 核对文档时结合源码与契约测试，不顺手改业务逻辑；不宣称正式渠道已有仅 main 才有的功能。
