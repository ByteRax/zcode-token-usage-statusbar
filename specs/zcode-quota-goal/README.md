# ZCode 套餐额度详情 · Goal 实施包

**目标项目**：ByteRax/zcode-token-usage-statusbar  
**参考宿主**：zai-org/ZCode 开源版 + 本机实际运行的发行版 app.asar + 本机只读数据  
**版本**：实施规格 v1.0 · 2026-11-30

## 快速开始（推荐）

1. 将此 ZIP 解压到插件仓库之外的临时目录，或仓库内明确忽略的目录（不要把本包、个人截图、证据原件直接提交到仓库）。
2. 在 ZCode 中打开插件项目根目录，保证开源版 ZCode 源码目录、本机正在使用的 ZCode 应用可读取。关闭会破坏用户工作的自动操作；无需提前解包 asar 或导出凭据。
3. 将 `START_GOAL.md` 中的启动文本发送给 ZCode，替换实施包路径。若源路径可确定，顺手填上；否则保留 AUTO 让 Agent 自动探测。
4. 选择真实 Goal 模式（宿主提供时）；不要假定 `/goal` 在所有版本都有相同解析行为。启动后主代理读取 `GOAL.md` 和全部规格，先完成 G0–G2 三方证据核验，再实施，直到验收门满足或有可复核的真实阻塞。
5. 直接在浏览器打开 `demo/index.html` 预览交互；这是独立静态演示，不连接账号、宿主或真实数据库，所有数据都是明确标记的调查样本/演示数据。实际插件必须使用真实适配器，不能搬入 demo 数据。

### 可选：提供明确路径

- 插件工作区：当前 ZCode workspace 根目录
- 开源宿主：例如 `/path/to/ZCode` 或 `D:\\src\\ZCode`
- 发行版资源：例如 macOS 应用 `Contents/Resources/app.asar` 或 Windows 安装目录 `resources/app.asar`（实际路径以运行进程为准）
- 本地数据库：按当前插件的 host/dataBaseDir/workspace resolver 查找；不要猜固定 `~/.zcode` 路径。

### 文件索引

| 文件 | 用途 |
|---|---|
| START_GOAL.md | 一次复制启动 Goal |
| GOAL.md | 总控指令、10 个代理、阶段门、授权、完成定义 |
| specs/01_SOURCE_AUDIT.md | 公开源码预核验 + 本机源码/发行版/DB/只读 API 取证协议 |
| specs/02_PRODUCT_DATA.md | 功能规格、数据定义、聚合、时间、MCP 快照和异常矩阵 |
| specs/03_UI.md | 入口、弹框、全部 Tab、交互、主题、窄屏、设置 |
| specs/04_ENGINEERING.md | 项目真实结构、接入、IPC、性能、安全、兼容、部署 |
| specs/05_ACCEPTANCE.md | 验收 ID、测试矩阵、真机截图清单、发布边界 |
| contracts/contract.md | 建议版本化契约（按证据落地而非假装已有） |
| contracts/samples.json | 调查样本与合成测试边界数据，禁止进入生产 |
| reference/PUBLIC_EVIDENCE.md | 本次实际取得的公开源码证据及 blob ID |
| reference/context-panel.png | 用户提供的原始界面截图 |
| tools/inspect_readonly.py | 可选 Python 标准库本机只读探针（asar 索引/关键词命中、SQLite schema；不读行内容、凭据或网络） |
| demo/index.html | 离线可交互的 UI 原型：双弹框、多 Tab、筛选、主题、窄屏、异常状态 |
| demo/previews/ | 11 张原型截图（非真实 ZCode/Electron） |
| demo/QA.md | 原型与辅助探针实际测试结果、限制 |

## 本包的事实边界

已从两个公开 GitHub 仓库读取相关代码和项目规则。读取时观察到宿主 main `a4b4445141eb7d3b3e99eada9292775383bfc44e`，插件 main `7ddcfdc4797883f3b2bef79f9084a08479045402`；各文件独立读取，blob SHA 见证据清单，不承诺跨请求原子快照。尚未取得你本机开源 checkout、实际 app.asar、个人数据库或实时接口响应，不能宣称完成实机逆向、实施或扣减验证。Goal G0–G2 专门补齐这些证据。对账、快照、820px UI、默认设置及热更策略是设计提案，不是宿主既有能力。

默认做完插件本地实现、测试、符合现有规则的安全热部署与实机验收；冷文件需用户重启，不能自行结束客户端。无默认远端推送、PR、合并、发布、重新打包实际 app.asar、付费调用、修改宿主数据库或凭据授权。只有用户另外明确授权才执行这些操作。证据不足的能力正确降级，不伪造通过。
