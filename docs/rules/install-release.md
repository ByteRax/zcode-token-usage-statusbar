# 安装、注入、更新与发布链规则
本文件记安装链特有的契约与陷阱；改码后的部署与热重载流程见 §8。

## 1. 分发文件登记（新增/改名文件必查）
新增分发文件的全部登记处由 `python3 sync_plugin.py --check` 的清单校验与 `tests/test_plugin_package.py` 核对，缺口测试会点名。

## 2. 注入与运行目录
- bounded 临时文件契约只约束共享/未知可写性的目标目录；写系统 TMPDIR 的开发侧工具与测试夹具豁免。
- Windows 默认安装位置用户可写；不要以「非提权会话」为由短路桥部署——会砍掉非提权用户的静态桥功能。
- Windows 手动安装遇 [WinError 5] 运行中替换失败属预期：客户端占用 app.asar，收尾靠监控等完全退出，勿当 bug 修。
- patch_install.client_running() 的 pgrep／ps 可能漏检，测试不要靠它判断客户端是否在跑。asar 被占用的收尾必须由宿主以外的监控进程执行，不能依赖 ZCode 自己的定时任务。
- 并行会话活跃时 sync_plugin.py 会把他人未提交的根文件改动扫进副本与运行目录；浮层/更新器异常先排查这条路径。
- 判断运行目录实际版本用 diff 根文件 + stat mtime + 备份名，不信 diag——diag 约每 15 次拉取才落盘、滞后数分钟；`diag-0.json` 不能当泵健康探针。运行目录分叉早于 main 时不要一步三方合并（会回退已合入改动）：先演进到 main 再叠加修复。
- 后台节流无短时上限：重注入证据字段（diag 的 FATAL 计数归零/消失、`window.__zusageGen` 递增）短时不变只说明尚未取得证据，不得断言没有重注入；diag 判据以 config 的 diag:true 为前提。不为取证改用户 config.json 的 diag 开关，改用 CDP 读 `window.__zusageGen`。未取得重注入证据前只说「已部署、待重注入验证」，不写「热重载已生效」；用户反馈「改动没生效」先查后台节流这条再查代码。
- --runtime 路径禁止 Path.resolve()（/var↔/private/var），只用 expanduser/expandvars/abspath。
- 运行目录的 `.main-gen/` 是主进程监督核的协议目录，只由 `runtime_lock.publish_domain_ready`、`scripts/deploy_hot.py` 与监督核写；不要手改，清单与字节不一致时监督核不加载。判「当前进程支持什么」只看 `evidence.json` 里的进程还在不在。细则见 [main-process-domains.md](../../specs/main-process-domains.md)。

## 3. 配置与开关
- 配置布尔读取必须区分三种状态：缺字段用默认值、非布尔算损坏、显式 false 才是关闭。

## 4. hooks 契约
- 拿不到交互式 sudo 时只能报告失败，不硬试、不用强制提权掩盖失败。
- 验收只认自然触发证据：`.pyc` 只是编译产物；可靠证据＝运行目录创建/更新+`plugin-session-start.json` 的 source/pluginRoot/result；手动跑 hook 不算自然事件验收。
- hooks→Node 全量迁移已评估并否决（hooks 无 env 字段、锁无 Node 等价物、远端链须留 Python）；勿重启整轮调研。

## 5. sudo 与卸载
- 彻底卸载顺序固定：`/uninstall-overlay` ＋ 重启 → GUI 卸载（只清注销/缓存副本/installed_plugins 条目，不碰 asar 注入行/运行目录/市场注册）→ 移除市场与克隆 → 删运行目录。
- 自动安装/修复成功后仍需重启；不替用户重启（heal_second_jump_enabled 显式 true 者除外），不用强制提权掩盖失败。
- 插件卸载浮层保留 `.plugin-overlay-optout`，阻止自动重注入和安装提醒，但不关闭运行文件同步与插件更新；仅卸载宿主插件也不保证旧主进程引用与浮层消失。
- 卸载浮层（`overlay_install.py remove`）会清掉运行目录的 `.main-gen`（业务域代际缓存），其余运行文件照旧保留以便重装。

## 6. 更新器与渠道
- 不静默切换用户市场来源，不启用被禁用插件。诊断更新失败先对时间窗（CDN 缓存与切源缓存各自的自愈窗口）。
- 新增「更新中不许做 X」的门必须同时看 busy 与 installActive，缺一会被跨实例在途安装绕过。
- 清单兜底安装复核：改名迁移与镜像回退意图（`mirror:true` 行）刻意不改 migrate——能写出这两种意图的 updater 必然导出可复核它们的 verifyRuntimeSync。两个 migrate 守护用例只防已知回归、不锁定语义：放宽其比对的改动仍须评审把关。validateManifest/downloadRelease 仓库校验保持严格：放宽既不可达，又会在 verifyCommittedRelease 留「版本已前进、运行目录未同步」的半成品风险。
- 仓库改名探测：API 优先于网页腿——代理环境网页主机常 504 而 api.github.com 稳定，网页腿的价值是不占匿名配额。探测答复决定更新器取包命名空间，是本特性新增的信任依赖，不能说成与改名前等价；仅按新名重查成功后才持久化。清单门与探测同源（api.github.com），不提供独立约束；残余风险＝有效 TLS 下控制该主机的中间人。owner 一致强化**已采用**（RaxBox 改名 R2 · U2，2027-01-01 维护者决策，A10 反方复核维持）：探测目标 owner 与注册 owner 不同时不作迁移证据、保留原始错误、不重查不落盘——跟随跨 owner 探测等于静默更换渠道 owner，与「不静默切换用户市场来源」相悖；代价是「连同 owner 一起转移」的仓库（含 fork）不再自动迁移，须手动重注册。同批采纳：官方名（当前名／官方旧名）的探测答复必须来自仓库 ID 1416473835（`GITHUB_UPSTREAM_REPOSITORY_ID`），ID 不符抛 `GITHUB_UPSTREAM_REPOSITORY_ID_CONFLICT` 且不降级到网页 HEAD；非官方仓库（用户自己 fork 的改名）不套 ID 锚，保留原探测行为。
- 迁移记录有意粘滞：只有删除 `repoMigration` 键可解除（重新注册同一来源无效），换取对旧 owner 名抢注的免疫。只改仓库名不改 owner；改名后不得在旧名下新建同名仓库（旧名可被抢注且会破坏重定向）。完整步骤见 [docs/maintaining.md](../maintaining.md#仓库改名)。
- 锁文件永久保留、不删锁解锁；不把冲突当成功，不删运行目录绕过并发或热修保护。
- 网络边界改动的验证法：以 `NODE_OPTIONS=--require` 网络陷阱（登记 GitHub/GitCode 主机）跑全量回归，应为零条请求。
- 插件改名后立即发布下一版，让渠道清单与包 manifest 都烙上新名。

## 7. 打包与发布
- 同步/打包/校验/预演/发布互不等价：完成前一步不代表后一步已发生。
- 渠道分支只进不退：tip 只能快进，禁孤儿提交与强推，用户授权也不豁免（细则见发布技能[渠道分支不变量](../../.zcode/skills/zcode-github-release/SKILL.md#渠道分支不变量硬约束)）。改渠道交付方式或写「宿主如何消费渠道」前，先取证宿主实际消费路径。
- 预演（`publish --dry-run`）不授予发布权限。
- 镜像步骤查询/创建/上传都带令牌：匿名查询共享额度会被 429，勿改回匿名。
- 覆盖/删除已有 Release 需用户明确指令；删除前 `gh release view --json body,assets` 存快照。`--publish`/`--confirm` 是安全门不是授权替代；外部写操作按当前明确授权执行。
- 各链联网边界不同（本地统计只读数据库、不上传用量；远端查询与更新另行联网）：对外文案不得笼统宣称「不联网」。

## 8. 改码后的部署与热重载
每轮代码修改完成后，在同一轮任务内主动执行适用的同步、部署与热重载验收，不等用户再次要求；不是每保存一次文件就部署。仅修改文档、测试或宣传素材时不部署；远端与 MCP 不能套用桌面热重载流程。

1. 先检查，再同步仓库副本：按改动范围跑语法检查与相关回归，未通过不部署。共享文件改完跑 `python3 sync_plugin.py` 与 `python3 sync_plugin.py --check`；同步会扫描整个共享清单，须先核对既有差异，不能把并行会话未完成、未验证的改动一并部署。
2. 核实当前加载位置：以目标客户端实际加载的 `inject-main.cjs` 路径为准，结合 asar 入口引用与当前进程启动信息核实，不默认仓库、插件缓存和稳定运行目录是同一份；`--dev` 已直接加载本仓库时无需重复复制。尊重显式 `hot_reload:false`，不为触发热更擅自改配置。
3. 安全部署：写入前比较运行文件、来源基与本次修改，保留运行目录热修和其它会话改动，禁止整目录覆盖或借重装绕过保护。`overlay_install.py sync` 是全名单可信同步、没有单文件参数，仅在来源身份匹配且所有待同步差异均属本次已验证范围时使用。选择性开发部署用 `python3 -B scripts/deploy_hot.py`：先带 `--dry-run` 看甄别结果，再去掉它并带 `--reason <原因>` 部署。出现 `preserved`、来源身份不符、运行目录领先或并行写入冲突时，停止该文件的部署并说明，不强制覆盖。主进程业务域文件（`domain-<组>.cjs`）按整组部署，同组有文件受保护、缺失或未登记则整组不动；本树经本工具部署的即可覆盖，并行工作树部署的自动合并，其余照旧受保护。**部署面＝依赖闭包**：被 require 的 hub／挂载文件须连同它 require 的同目录模块与引用的视图 entry 同批部署；`--audit` 闭包自检失败即未完成；验证覆盖按部署面计、不按改动面计。
4. 按生效类型触发：
   - `overlay.js`、`turn-stats.js`：部署后由主桥按 mtime 轮询检查（缺省 5 秒；`hot_reload` 显式 `true` 为 2 秒、显式 `false` 关闭），任一变化即整体重注入；不刷新页面或重启客户端冒充热重载。
   - `zusage.py`：同一轮询发现变化后自动重启常驻 Python。只改被它导入的 `usage_stats.py` 或 `token_pricing.py` 时主桥不会察觉，须连带更新运行目录 `zusage.py` 的 mtime。
   - 主进程热换子模块（`quota-client.cjs`、`model-puller.cjs`、`plugin-updater.cjs`、`plugin-release.cjs`、`plugin-storage.cjs`、`engine-patch.cjs`、`sysmon-client.cjs`、`mobile-relay.cjs`、`python-runtime.cjs`、`pet-library.cjs`）：部署后由 loader 的 `hotReloadMainModules` 热换，零重启生效；旧版 loader 上仍需完全重启。
   - 主进程业务域 `domain-<组>.cjs`：整组写完后发布就绪清单，监督核验证、排水、换代、健康检查通过才提交，零重启生效，被拒时旧代继续服务；更新器的可信同步同样发清单并在同一个钩子里换代销账。手工覆盖不发清单不加载；热更关闭或运行目录的引导层还没有监督核时不换代（待重启）。
   - 冷文件 `inject-main.cjs`（引导层）、`main-supervisor.cjs`（监督核）、`account-*.cjs`、`theme-*.cjs` 及 `theme-store-worker.py`（信任根、合同与目录、JSON、存储），以及首次注入、加载路径、asar 桥补丁变化：不能热重载，只报告待完全重启，不自行退出或重启 ZCode。主进程业务改动应落在域文件里。
   - 其它 Python 工具在下一次相关调用或新进程生效；MCP 已导入的模块要重启对应 MCP 进程，文件同步不等于重新载入。
5. 验证确实生效：部署前记录基线，部署后至少留一个轮询周期再查运行证据——同一 renderer 未导航、未刷新时 `window.__zusageGen` 递增；Python 看常驻子进程更替与启动日志；主进程子模块看 sync 链写入的 `.plugin-restart-required` 在一个热 tick 内被自动销账。轮询可能被宿主窗口后台节流无限期延迟（客户端被遮挡时部署可数十分钟不重注入）：可 `touch` 运行目录热文件强制重触发。业务域看 `.main-gen/evidence.json`（代际前进、PID 不变、`lastOutcome.state` 为 `ACTIVE`、`oldResources` 全 0），`scripts/deploy_hot.py --report-json` 留证；拒绝、回退、等不到结论都按失败计。文件 hash 一致或单条触发日志不能单独证明成功；客户端未运行、通道不可用或受保护而未部署时，如实标记「未触发／未验证」。随后验证本次目标行为，桌面 UI 优先用真机 CDP，并检查新增错误。

不要把「尚未确认加载路径」当作交付终点：能安全核实时就在同一轮部署；只有证据不足、受保护差异或权限限制等无法自行解决的阻碍才停止，并列出阻碍和未部署文件。仓库测试通过或插件副本同步不等于已部署；仅重启客户端也不能让尚未部署的源码生效。要求用户完全重启前，先确认冷文件已安全部署到实际加载目录；交付不把一种状态冒充另一种（四态见 AGENTS.md）。
