# 插件更新测试

## Git chip 折叠反馈浏览器夹具

从仓库根启动仅监听 loopback 的静态服务，打开 `tests/git-compact-fixture.html`。点击「Run boundary」验证临界宽度收敛，再点击「Run wide」验证恢复展开；结果中的 `switches` 应为 0，`nativeSwitches` 至多为 1，`errors` 为空。点击「Run level sweep」验证四级响应式（v383）：宽度 900→200→900 扫描后 `levels` 应只含 L0–L3I/hidden 的单调可达档位、`overlaps` 应为 0、`errors` 为空。夹具按宿主的克隆测量方式裁决原生按钮，使用真实浏览器几何，但不替代 Windows／Electron 实机验收。

## 自动回归

在仓库根目录运行，无第三方依赖，不操作真实插件库存：

```bash
python3 -B scripts/check_all.py --dev   # 日常迭代：预检 + 按风险选出的必要范围
python3 -B scripts/check_all.py --gate  # 发版/排障用的全量门禁（提交/合并前不跑）
node --check inject-main.cjs
python3 sync_plugin.py --check
```

手机回归在内存或临时目录用当前源码构建，仓库根不留油猴产物（两份脚本随正式 Release 作为资产分发，发版时由 `release_tool.py publish` 自动构建并上传）。`python3 scripts/check_all.py` 会按当前源码在临时目录构建两份脚本、做语法检查并跑一次只读 `--check`，不需要单独运行构建器的 `--check`。一键检查的各模式（`--dev`、`--gate`、`--full --fresh`、`--quick`、`--changed`、`--plan --phase`、`--profile`、`--report-json`）、跨 worktree 互斥锁与退出码约定见 `scripts/check_all.py` 的模块说明。

测试按验证对象分五层，Source/Transform/Product 三层为测试主体，后两层落在部署与发布工具的用例里：**Source**（读带注释的 `src/` 分片，验源码契约）、**Transform**（`tests/test_js_strip_comments.py` 的转换契约与 `tests/test_verify_js_transform.py` 的独立裁判，后者在 quick 里也作为 `verify_js_transform.py` 步对六个产物全量核对）、**Product**（直接装载 `overlay.js` 等发布产物的行为测试；产物的逐字节完整性由 `sync_plugin --check`、quick 的转换验证步与发版 `preflight` 共同保证，helper 的行数核对只作过期定位）、**Deployment**（`tests/test_deploy_hot.py` 验证实际待部署字节：候选验证状态、缓存键绑定与 `install_file` 写盘门）、**Release**（`tests/test_release_tool.py`/`test_release_integration.py` 验证冻结发布资产：快照构建、ZIP 条目绑定、油猴内嵌核对）。Source 层通过不等于 Product 层通过——同观察面的改动优先补 Product/Deployment 层用例。浮层测试里以**注释行**为锚的切片和断言必须经 `tests/helpers/overlay-extract.cjs` 的 `readOverlaySource()` 取源码：它返回带注释的 `src/overlay/` 分片拼接。`overlay.js` 是去注释的构建产物，拿它找注释锚点会失配；只用代码行当锚点的测试直接读产物仍然有效（现有 35 个测试文件如此），新写的测试统一走 helper。核对产物字节（体积、去注释结果）用 `readOverlayProduct()`。

覆盖自动更新默认开启、缺失字段/配置的默认行为、显式关闭跨重启保持、损坏/非布尔配置禁止自动执行、开启时按限频规则检测/安装、1 小时限频（独立固定毫秒边界）与跨重启保持、手动检测不安装、手动更新、错误与重试、禁用插件保护、固定动作与本地窗口信任边界、版本比较、原子同步、手改保护和旧会话防回滚。
另覆盖逐问速率行：`--current` 守卫（本会话提问时刻按会话记录，多窗口交替提问互不误吞；纯问答轮输出为空）、思考口径（分子 = output 已含思考不另加、含思考段窗口 = completed−started，据 raw_usage_json 裁决）、加权速率/首字/段数峰值/会话累计口径、⚙ 面板开关（`answer_rate_line` 关→不注入指令仍写状态、缺省/损坏/显式 true→开启）、hook 输出严格 JSON（`test_token_rate.py`）。
另覆盖浮层历史统计行：重启恢复的零输出或缺字段历史轮不误报不可用；tracker 记录滑出或换代后保留已有行；在途数据库富文本仍可替换占位，同轮容器重挂时已有缓存可恢复，回推在重挂前后到达均不重复查询（`overlay-bridge.test.cjs`）。无有效统计或缓存的历史轮不补造数据。

另覆盖客户端升级覆写后的真实微型 asar 重注入、非默认目标定位、无 loader 的独立更新启动、离线待同步恢复、跨进程锁和 Windows 无窗口收尾，以及仅运行时主进程文件更新时的重启提醒、SessionStart 诊断记录与写入失败时 stdout 协议保持。仅临时夹具作为写入目标，不修改真实配置、标记或 `app.asar`。

另覆盖真实多进程 OS 锁唯一持有者、EOF/父进程退出释放、同步交错防回滚、同版持续热修保护、安装提交后超时/孤儿安装进程协调、跨实例检查中关闭、持久重启哈希确认、相同源 mtime 的实际 loader/常驻 Python 热更新，以及 quiet/可见监控/`--finalize` 的来源/TMP 身份检查和短暂占用重试。测试只使用临时夹具，不操作真实客户端；Windows 分支测试不等同于 Windows 实机验收。

另覆盖正式 GitHub Release 筛选、分页、资产来源和 SHA256、目录/远端/源码清单三路分流、自定义 storage 与官方 CLI 一致性（普通 list --json 顶层数组与 list --available 对象包络两种真实形状）、安装前关闭/禁用/卸载、来源/ref 变化、安装提交结果错配持续阻止同步及离线恢复。安全解包检查完整源码白名单、JSON/资源引用、路径/符号链接、真实压缩流/CRC/大小边界；发布工具共享此校验器。发布只使用临时仓库和 gh stub，真实源码 build → verify → download → unpack 有闭环回归，不执行真实发布。

另覆盖 R1–R14 修复：真实 Node 验收器与 SessionStart/sync/install 入口联动、活安装 PID 和错误 Release 拒绝、跨版本部分写入恢复并保护真实热修；语法失败包不能被手工/quiet/可见收尾激活，独有 TMP 暂存与发布中断可重试；所有运行时配置写入口共享锁；仓库大小写、版本化非核心文件增删、字面 argv、重定向总超时取消；实际双语 tooltip 和热更新代际清理、真实并发 hooks、本问开始时间/轮次身份与旧 schema 降级、未完成同步提示不冒称安装成功。

另覆盖 Windows 上的文件竞争面与 stdio 入站编码：空锁文件补位字节的竞争按 busy 处理、标记文件替换与删除遇并发读者短暂重试、只读目标失败后不留临时文件（`test_runtime_lock_windows.py`：Windows 竞争面用真实句柄、非 Windows 跳过，另含跨平台的入站与重试语义用例）；`usage_mcp.py` 与 `zusage.py serve` 的入站帧按 UTF-8 解码（`test_usage_mcp_stdio.py`、`test_serve_stdio.py`，给子进程钉 `gbk:strict` 代码页，任何平台都能咬到）；测试文件自身的布局契约——定义了 TestCase 的测试模块恰好一个 `__main__` 守卫且是最后一条语句（`test_test_file_layout.py`）。

## 远端路由与恢复回归

在仓库根目录可单独运行：

```bash
python3 -B -m unittest discover -s tests -p 'test_remote_targets.py'
node --test tests/inject-remote-recovery.test.cjs
```

这些测试使用临时客户端设置、数据库/传输夹具与隔离查询泵，不应访问真实 SSH 服务器、个人配置或真实客户端注入。覆盖 SSH/WSL/Docker 自动连接适配（WSL 生成 `wsl.exe --exec` 通道、3.16 `remote:server:` 升级身份按原样路由）、`auto` 与旧 `enabled` 开关独立、手动 `identity`/`identities` 绑定、多目标路由和独立 `today`/错误、失败与暂未找到会话的持续重试，以及统计查询链恢复。更新后的 JSON scope 协议与工作区身份隔离需配合全量自动回归检查，不能只凭脚本语法通过就宣称跨机验收成功。

Node 查询泵回归还覆盖首个成功/SSH 失败/error/null 响应后的实际定时续查、已有链连续错误与空响应、同 SID 切换身份免握手、同 SID 跨窗口/分栏 scope 隔离、晚加载/不可信/歧义身份默认关闭路由后由合法 IPC 恢复、配置与客户端设置变化打破去重、常驻进程错误/看门狗及单次查询只结算一次，以及彻底关闭后停止远端轮询、重新开启时恢复。不会替宿主执行真实 SSH 重连。

真实宿主 schema 回归检查本窗口会话节点的 SID、paneId、身份协议与字段一致性：无历史/无分组的远端主标签页可按当前节点路由；其它窗口删除本地记录、覆写或删除同远端工作区 last-session 均不能改变本窗绑定；本地与远端同 SID、节点身份切换/撤销、脱离 DOM、未知协议、可信 workspace IPC 与 tasks 否决均保持来源隔离，迟到远端载荷不会重新点亮已撤销身份。renderer 补丁回归覆盖 3.15.3/3.16.1 属性映射、旧补丁原子升级、重复安装幂等、卸载还原、缺失/重复锚点、内容篡改与未知版本拒绝；真实归档只读预验输出到临时目录，不修改客户端。

文档与配置还需检查：`config.example.json` 及 Markdown 的 JSON 代码块能解析，手动多服务器例子含身份，README 本地链接/锚点有效，`README.md` 与 `README.zh-CN.md` 一致，中英文远端发布范围与限制一致。

**验收边界**：夹具结果不等于 Windows/macOS 桌面、多服务器或各种 SSH 认证方式的实机验收。源码 `main` 尚未发正式 Release；真实使用需更新本机安装副本、完全退出重启，并手工在 SSH 远端部署同版本查询脚本。插件不会自动登录、解密复用宿主密码/加密私钥、安装远端脚本或替宿主自动重连 SSH；自恢复仅指统计查询链持续重试及宿主重连后续查。partial 远端 IPC 不等于当前主 pane 归属；身份未知或归属歧义时不推断，主标签页路由未经实机验收前不能宣称生效。桌面 JSON 链支持不代表 MCP/回答速率自动跨机，纯 CLI 无状态条 UI。

另覆盖宿主插件契约：市场条目的中英本地化及 Release 渠道保留、统计命令路径/会话的 POSIX 参数引用、Windows PowerShell 编码调用的字面参数、短 MCP 服务键与钩子 matcher/超时；`usage_mcp.py` 真子进程的 stdio 帧契约——帧尾 LF、stdout 不含 CR，POSIX 上给子进程换上开着换行翻译的文本 stdout 来模拟 Windows 文本模式（`test_usage_mcp_stdio.py`）；SessionStart 两层异常路径、卸载豁免和探测权限失败、安装未完成和正常重启提示均检查有效的 `additionalContext` 通道（`test_plugin_contract.py`、`test_session_start_channels.py`）。Windows 原生 CMD/Git Bash 执行测试仅在相应环境运行，macOS 会明确跳过；编码结构校验不代表 Windows 实机验收。

## 宿主真实 CLI 集成（macOS）

```bash
python3 -B tests/plugin-cli-smoke.py
python3 -B tests/plugin-commands-cli-smoke.py
```

需要已安装 `/Applications/ZCode.app` 和 macOS 自带 `sandbox-exec`。脚本在临时 HOME/cwd 下建立无 hook/MCP 的最小市场，运行官方添加、安装、检测及更新命令，验证 1.0.0 升为 1.1.0 的安装记录与缓存，并测试真正的 `createUpdater` 及独立 `--auto` 子进程入口。独立入口仅附带固定 JSON 输出的同步夹具脚本，不包含真实注入器。网络、临时目录外写入、读取真实 HOME/仓库/asar 均被沙箱拒绝。临时目录会自动删除。

`plugin-commands-cli-smoke.py` 使用真实客户端 CLI 和临时 bundle 副本，验证三个裸名命令的 list/inspect、实际协议命令目录与纯文本参数展开，旧插件前缀名明确 not-found；还验证旧聊天安装/更新子命令只返回 Usage，以及短 MCP 服务键对应的模型工具名。只复制清单、命令和被测分派代码，不复制或运行 hook/安装器；不启动模型、NDJSON 会话或 UI，因此不是界面端到端测试。bundle 结构改变时会明确失败，不退回模拟实现。

## 安装文案冒烟（macOS，联网）

```bash
python3 -B tests/install-prompt-smoke.py github    # 或 gitcode
```

需要已安装 `/Applications/ZCode.app`、macOS 自带 `sandbox-exec` 和网络。脚本在临时目录里模拟一台全新机器（独立 HOME；真实 HOME、仓库与任何 asar 不可读，临时目录外不可写，执行前先用探针证明隔离成立），按 README 安装文案里的命令原样走一遍：添加市场、安装插件、运行安装器，最后核对插件登记与状态条注入，并输出每一步的耗时。状态条注入打到临时目录里的假归档上，不触碰真实客户端。不调用模型、不读取凭据；它量的是「代理照做即可」的确定性部分，代理自己摸索的时间不在其中。

文案与脚本的一致性由默认回归 `test_install_prompt_contract.py` 锁定：三份 README 的安装文案必须包含脚本实跑的每一条命令。改动文案里的命令后，先跑本脚本确认在全新环境里仍然装得上。

## 速度格实机量宽探针

```bash
python3 -B tests/speed-slot-live-probe.py              # 逐档量全部状态面（静态）
python3 -B tests/speed-slot-live-probe.py --watch 60   # 真实对话进行时持续观察 60 秒
```

在装了本插件的 ZCode 桌面端所在机器上运行（macOS / Windows / Linux，只需 Python 3.8+，不需要 Node）。脚本经宿主的 CDP 调试口（`inject-main.cjs` 启动时强制补开 9229）把 `tests/speed-slot-live-probe.js` 送进渲染进程，对当前页面的第一条状态条逐档、逐状态面量速度格与邻格的矩形，量完原样还原；页面里有精简样式的速率 chip（`.zu-tsb`）时另量它的三档（精简样式下状态条隐藏、可能没有速度格，此时只量 chip）。只读，不改任何文件、不写入数据。判据：同一档位里全部状态面的速度格宽度只有一个值、邻格位置只有一个值、数值不越界（亚像素），界面字号 14px 时再核对目标区间；退出码 0 通过 / 1 有异常 / 2 连不上或页面里没有状态条。用于真实 ZCode 布局与 Windows 校准，不属于默认回归。

`--watch N` 是持续观察模式：在 ZCode 窗口可见、对话正在进行时运行，页面侧脚本（`tests/speed-slot-live-watch.js`）每 100ms 读一次每条状态条的速度格，按与速度格自身宽度无关的布局签名归组，报告同组宽度是否恒定、数值是否越界、格面切换序列与各态停留时长下界、同可用宽度下的档位来回次数。只读，到时自停并清掉定时器（Python 一侧被中断时页面侧最多再跑到 N 秒上限后自停）；只观察调试口列出的第一个页面目标，多窗口时是其中一个窗口里的全部状态条。退出码 0 通过（采到可量样本、格面发生过变化、无异常）/ 1 异常 / 2 连不上或观察中断 / 3 观察期间没有可量样本或格面从未变化（例如窗口隐藏、会话空闲），3 不算通过。判定函数的隔离回归在 `tests/test_speed_slot_live_probe.py`。

## 浮层打开延迟基准（RaxBox Performance）

```bash
node tests/perf-hud-bench.cjs --mode v3 --runs 60 --idle-ms 10000 --hover-delay 0   --json /tmp/v3.json
node tests/perf-hud-bench.cjs --mode hud --runs 60 --idle-ms 10000 --json /tmp/hud.json   # 性能 HUD 实现后
```

同一条真实数据链：合成库（`tests/helpers/perf_fixture.py`）→ 真实 `zusage.py json` 快照 → 隔离 Chromium 里的真实 `overlay.js`。量悬停门槛之外的渲染延迟（DOM 可见与其后首帧，P50 / P95）、页面节点数、开合 50 次前后的监听数与堆、空闲段的定时器回调与脚本、布局耗时。悬停门槛与渲染分开记，先预热再取样。数字只作同机多轮对比，不作预算判定：量的是隔离页面，没有宿主、主进程域与常驻 Python，延迟不含光栅化与合成。没有 Chromium 的机器上退出码 2。`--smoke` 只跑一次打开，供默认回归里的冒烟用例（`tests/perf-hud-bench.test.cjs`）确认工具没坏；它不断言任何延迟数字。基线数字与口径见 [基线记录](../docs/performance/raxbox-performance-baseline.md)，预算见[性能域规格](../specs/raxbox-performance.md)。

合成库夹具的冻结事实、手算期望值与旧出口 golden 在 `tests/test_perf_fixture.py`。

## 设置面板交互

```bash
node tests/plugin-update-demo.cjs
```

访问 <http://127.0.0.1:8799/>。页面载入真实 `overlay.js` 和更新器，市场响应、安装记录、配置和同步报告使用临时测试数据。不会更新真实插件。

1. 点 ⚙，确认自动更新默认已勾选（夹具未运行定时 tick）、检查更新可用、立即更新不可用。
2. 先关闭自动更新，确认配置记录 `false`；点检查更新，确认检测到 1.1.0，当前仍为 1.0.0。
3. 点立即更新，确认当前变为 1.1.0，出现重启及保留热修文件提示。
4. 开启自动更新，确认配置保存；关闭后仍可手动检测。
5. 点模拟网络失败，再手动检测，确认失败原因可见且按钮恢复可用；恢复网络后可重试。
6. 切换 English，确认更新文案、开关和版本状态保持。

`/evidence` 是只读测试动作日志，包含调用的固定 CLI 参数、临时配置与当前状态。结束时 Ctrl+C 清理临时目录。

生产环境的初次升级仍由用户在“设置 → 插件管理”完成；源码/清单更新不等同于已安装插件升级。GitHub/GitCode 来源按市场缓存清单分流：zip 清单走正式 Release 检测与 ZIP/hash 核对；源码路径清单与本地目录市场交给宿主插件管理器按清单更新，不执行 git pull。
