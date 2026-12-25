# 全面热更新 3.0：多工作树组合部署、任务独立撤销与运行证据

旧部署把 Git 工作目录当发布内容：同伴工作树的字节靠回读它的活树拼出来，来源账只记最终字节归谁，撤销只能回到
备份；「成功」看的是页面代次和常驻进程集合这类弱信号，别人的更新也能满足。本文是组合协议（`scripts/hot3.py`，
`scripts/deploy_hot.py` 的私有模块）与配套运行时改动的单一真相；代码旁的注释与本文冲突时先改本文再改代码。
主进程代际协议本身见 [main-process-domains.md](main-process-domains.md)，部署操作步骤见
[install-release.md](../docs/rules/install-release.md) §8。

目标与不变量：

1. **发布的是冻结对象，不是工作目录。** 每个任务（工作树）冻结一份相对自己分叉点的增量；组合恒等于「基线＋有序任务
   向量」的纯函数，可离线重放；删除同伴工作树不影响已发布的组合。
2. **每个任务独立更新、停用、恢复、撤销。** 撤销只把该任务的活动修订换成上一个，其余任务保留；依赖不满足时返回最小
   阻断链，不自动降级别人。
3. **不覆盖别人的成果。** 运行目录里不属于任何已知写方的字节（外部热修、旧工具覆盖、整包更新）受保护；已有活动层时
   旧工具不能绕过协议覆盖。
4. **成功必须有运行证据。** 「曾成功」和「此刻仍有效」分开：事务号、代次、逐窗口／逐实例的实际加载摘要；PID 不变只证明
   宿主没重启。
5. **用户数据不进协议。** 配置、主题锁、账号、会话正文只读对账，从不改写；凭据不进对象库与日志。

## 1. 身份与持久对象

全部落在运行目录 `.main-gen/hot3/`（沿用 `.main-gen`，扩展其版本化私有子目录）：

| 路径 | 内容 | 写入方 |
|---|---|---|
| `store.json` | 唯一权威活动清单：`targetId`、`generation`、`baseline`、`composition`、`tasks`、`trusted`（可信组合栈，深 8）、`previousGood`、`pending`、`epochs`（各组 epoch 高水位）、`head`、`limits`（保留上限）、`kept`（留盘表：被任务删除、协议没有删盘的基线文件此刻盘上是哪一版）、`recovered`（按日志补齐过的切换，深 32） | 协调器，锁内 |
| `objects/<aa>/<sha256>` | 内容寻址对象：文件字节、分片字节。只读 `0o444`、禁硬链接、读时复核摘要；同名不同内容即 `CORRUPT`，绝不覆盖 | `Store.put` |
| `revs/<task>/<rev>.json` | 任务修订（不可变）：分叉点、逐单元增删改（旧／新摘要）、产物级前后字节、依赖、构建指纹 | 冻结 |
| `tx/<tx>.json` | 事务日志：阶段、所有者与 fencing token、读集、逐文件前后镜像、就绪清单、回执、联动恢复标记。终态事务的日志只留最近 200 份（`head` 与未决的永不在内），回收时清 | 协调器 |
| `requests/<requestId>.json` | 幂等请求：只记**提交成功**的事务；回滚掉的尝试不进表，同一个 requestId 重试是一次干净的新事务 | 协调器 |
| `candidates/<task>.json` | 任务最近一次冻结的候选（latestCandidate）：只是线索 | 冻结 |
| `gc-plan.json` | 回收计划：不可达对象与各自第一次被判为不可达的时刻 | `--gc` |

其它索引都能由 `store.json` 与已提交日志重建。写入一律同卷临时文件 → fsync → 原子替换 → 目录 fsync；读取只认可信根内
的常规文件，符号链接／重解析点／越界／摘要不符一律 `CORRUPT` 拒绝执行。

- **targetId**＝规范化真实运行根的摘要；运行目录被移动后对不上即 `TARGET_MOVED`。
- **taskId**＝持久在 worktree 私有 gitdir 里的 `zusage-task-uuid`（不进版本库，随 `git worktree move` 走）。分支与路径只作
  显示。复制工作树会带走同一个 UUID：登记路径仍存在即 `DUPLICATE_UUID`。UUID 不是安全凭证。
- **修订**（rev）＝`taskId`、分叉点 `fork.base`、`delta`（单文件 `{op, base, new}`，分片型只存改动分片的旧／新字节）、
  `depends`、`abi`、`build`、`scope`。修订里**不存产物级快照**：产物由组合阶段按分片重建并过转换验证；可部署的分片型文件
  全是转换产物，「运行目录里是整体封存的遗留字节」这种情形的合并结果过不了转换验证，本来就会被 `UNVERIFIABLE_PRODUCT`
  挡下（`products` 字段保留为空，读旧版修订时仍认）。修订号是内容身份：同一内容重复冻结得到
  同一个修订；冻结时刻不进身份。相对分叉点没有增量时不建修订（空计划不建代、不重写）。
- **组合**（composition）＝基线摘要＋`tasks`（任务→修订）＋`order`（稳定拓扑序：依赖在前，同层按 taskId）＋`files`（逐文件
  投影：整体摘要、分片表、归属成员）＋构建指纹。**向量摘要**（谁以哪个修订参与、什么顺序）与**内容摘要**（投影到磁盘的
  字节）分开：成员变了而字节没变是 `EQUIVALENT`，只更新归属账，不虚构 reload。
- 规范编码：键排序、无空白、不含路径、时钟、随机数。

## 2. 组合语义

`compose()` 是纯函数：基线 ＋ 有序任务向量 → 组合。逐文件三方移植（ours＝组合现状，base＝任务分叉点，theirs＝任务修订），
`git merge-file` 为主、零上下文逐行复核假冲突；**从不回读任何同伴工作树**，只读冻结对象，只跑本工具的构建器。

保守拒绝（`CONFLICT`，运行目录保持上一代，冲突双方与冲突单元都点名）：

| 冲突 | 含义 |
|---|---|
| `MODIFY_vs_MODIFY` | 同一处两边都改而三方移植合不了（同一行、二进制、顺序歧义） |
| `DELETE_vs_MODIFY`／`MODIFY_vs_DELETE` | 删除对修改；重命名只表现为一侧删除、一侧新增 |
| `ADD_vs_ADD` | 两边各自新增同名（分片）文件而字节不同 |
| `CASE_ALIAS` | 文件名或分片名只有大小写不同 |
| `GRANULARITY` | 组合里按分片管理、任务只带来整体字节（拿不到分片原文） |
| `ORDER_AMBIGUOUS` | 同层任务交换发布顺序会得到不同内容（每个文件：与依赖一致的先后不超过 24 种时全部重放，结论精确；更多时在 24 次重放内尽量让每一对互不依赖的任务各交换一次，超出的不再交换；有依赖先后的不交换） |
| `GROUP_INCOMPLETE` | 业务域整组不完整（组内有文件被删） |
| `CLOSURE` | 合并后的字节缺依赖闭包 |
| `IPC_DUPLICATE`／`ABI_MISMATCH`／`ID_MISMATCH`／`RESOURCE_EXCLUSIVE`／`CONTRACT_UNREADABLE` | 静态契约（§2.2）：文本合得下去、运行合不了 |

相同字节去重但保留双归属；停用其中一个任务，内容仍在、成员变化（`EQUIVALENT`）。任务的新修订替换旧修订：先从组合移除
旧修订再加新修订，不累加历史差异。

**点名范围发布**（`--files a.py b.js`）只替换范围内文件的贡献：本任务先前发布过、这次不在点名范围里的文件，修订条目原样沿用
进新修订（修订不可变，内容变了就是另一个修订号；范围内没有增量而范围外还有贡献时修订原样不动、不建代）。不沿用的话，一次
`--files zusage.py` 会把范围外的贡献静默退掉——点名时没改的文件在冻结快照里看起来就像「还原了」。不带 `--files` 的全量发布才是
「按工作树现状重新评估」：还原到分叉点的文件退栈。

**任务删除基线文件**：组合里它是被删除的，但协议不删盘（留给可信同步）。删除那一刻留在盘上的那一版（可能是本任务自己改过的
字节）记进权威清单的留盘表 `kept`；之后的读集与漂移判定认它，不算外部写入。别的字节照旧受保护（`EXTERNAL_WRITE`）。文件回到组合
里（回滚这次删除、别的任务再带回来）即出表。

### 2.1 采纳与遗留字节

`--migrate` 把现有运行目录纳入协议：基线按一个固定提交逐文件核对。运行目录字节等于该提交的就按提交内容建基线（分片型
带分片，之后可按分片三方移植）；不等于的（遗留 union、外部热修、领先字节）整体封存为 **legacy** 基线并标「不可独立撤销」
——不猜分。先 `--migrate --dry-run` 看 shadow 盘点。

转换产物（`overlay.js` 等六个，见 `deploy_hot._VERIFY_PRODUCTS`）只能写「分片重建＋完整转换验证」过的字节。运行目录里该
产物是整体封存的遗留字节或被外部改写时，拿不出未转换原文，过不了转换验证：组合阶段即 `UNVERIFIABLE_PRODUCT` 阻断（干跑也
如实报出），其余文件照常可发布。要让该产物重新可部署，先用可信同步把运行目录的这个文件对齐到某个提交的构建。

### 2.2 静态契约（文本合并成功不等于候选成立）

按组合后的字节核对，不执行任何脚本：

- **IPC 名**：两个及以上任务各自引入同一个新的插件请求动作名（`<变量>.action === "…"`）。基线里已有的不算（同出一源的
  同一行会合成一份）。
- **ABI**：业务域导出的 `abi` 与将装配它的监督核（运行目录 `main-supervisor.cjs` 的 `ABI`）不符。读不到监督核时静态契约不下
  结论，留给监督核装配时自己拒。
- **资源独占**：多个域文件导出同一个 `id`，或 `id` 与文件名（`domain-<id>.cjs`）对不上。

### 2.3 分叉点移动（合并、squash、rebase、部分摘取）

任务上一版修订冻结之后，工作树的分叉点变了（rebase、合入主干、上游摘取），此时「相对新分叉点的增量」只是线索：它可能
已经不含被上游摘走的那部分。只有证明「上一版加过的每一行，候选组合里都还在」才按新候选走：

- 相对新分叉点没有增量、且候选组合（本任务移出）仍含上一版加过的全部行 ⇒ 贡献已由基线或其他任务提供，退栈，内容不变
  （`EQUIVALENT`，无重复贡献）。
- 有增量、且候选组合含上一版加过的全部行 ⇒ 残差替换上一版（普通 rebase：无关的主干改动不随任务进来，它属于基线更新）。
- 证明不了（上游只摘了一部分、冲突基线解法不同、squash 进了主干而运行目录基线还没跟上）⇒ `FORK_MOVED`：本任务的贡献保持
  现状、没有写入。要退掉它请显式 `--rollback`／`--suspend`。

分叉点没动时口径不变：工作树还原到分叉点即贡献退栈。

### 2.4 撤销、停用、恢复、紧急回退

- `--rollback [TASK] [--to REV]`：只把该任务的活动修订退回「激活历史里比它更老的最近一个生效过的修订」（或 `--to` 指定的
  修订），其余任务保留；回滚也生成新代次。连续回滚一步一步往回走（r3 → r2 → r1），不是在最近两版之间来回切换；要到更新的
  修订得点名 `--to`。没有更老的返回 `NO_PREVIOUS`（legacy 封存层不可独立撤销）；要移除贡献用 `--suspend`。每个任务的激活
  历史记在权威清单的任务条目里（`history`，深 64）。
- 依赖方的修订不会被自动降级：`B3` 依赖 `A2` 时撤销 `A2` 返回 `BLOCKED_DEPENDENCY` 与影响链；`--with-dependents` 是显式授权的
  联合事务。
- 撤销自己已过期的修订（`--expect-revision` 对不上）返回 `STALE`，无写入。回滚时同伴发布或本任务修订已过期：锁内重算或拒绝，
  无旧清单覆盖。
- `--suspend`／`--resume`：从组合里移除／带回任务的贡献，修订保留。暂停、恢复不复活后来修订删掉的功能（A2 删了 A1 的功能，
  暂停再恢复再回滚，删除不随回滚复活；明确回滚到 A1 才恢复）。
- `--undo-last`：紧急回到上一可信组合——整个任务向量退回 `previousGood`（被否定的那代不进可信栈）。
- 撤销只动代码文件：用户此后更新的配置、切换或卸载的主题一律保留，并对账给用户看（`--theme-root` 给了才只读记录主题锁）。

## 3. 发布协议

1. **无锁冻结**：前后两次枚举摘要一致才认（新增、删除、同 mtime 改写都会让摘要变）；有界重试后仍不稳定即 `SNAPSHOT_UNSTABLE`。
   只采集本任务允许范围，取工作区最终字节，不叠加 index。以 `requestId` 去重；同任务未激活候选可合并，只允许最新有效候选
   提交，旧请求得 `SUPERSEDED`。
2. **无锁组合与验证**：三方移植、固定可信 builder 重建、original→artifact 转换验证、语法、闭包、整组、静态契约（§2）。不执行
   其他树的构建脚本。
3. **锁内**（先目标部署锁，再 `plugin-runtime.lock`）：重读代次、任务向量、读集、未决事务；过期则解锁重算（退避有界）。读集：每个
   组合文件的磁盘现状必须等于活动组合或候选，否则 `EXTERNAL_WRITE`（被任务删除的基线文件认留盘表，§2）；要写入的文件是
   符号链接则 `PROTECTED`（不写穿、不替换链接）。持久预留事务号、fencing token 与各组 epoch（高水位＋1，不依赖时钟；
   `PREPARED`）。
4. **写入与发布**（锁内）：逐文件原子替换（备份、写前比对、写后回读沿用 `install_file`；写盘终检要求本进程持有这份字节的完整
   转换验证记录），业务域整组发就绪清单（带 `fence`／`composition`／`requestId`）。先持久化恢复引用（逐文件前后镜像）再动盘。
   写盘前检查：验证账里有完整验证记录的转换产物（语法已验过）只做「临时文件回读 == 要部署的字节」的比对，不再起一次
   `node --check`（`overlay.js` 一次 60–80 毫秒，在渲染端「落盘 → 生效」的关键路径上）；回读不一致照旧拒写。账里没有记录的
   产物与非产物文件（业务域、热主模块、Python）照旧做语法检查。
5. **锁外取证**：业务域按本次事务号的回执（§4），渲染端／常驻 Python／热主模块各给独立结论。各通道的 `withinMs` 是「开始动盘
   （`activatedAt`，写第一个文件之前）→ 真实生效」：通道自己记了生效时刻的就是直测值（`withinMsBasis: "recorded"`——回执的
   `at`、ready 记录的 `at`、页面的 `__zusageBootedAt`）；没记（旧浮层、旧常驻内核）或明显不对的，只是取证上界（`"observed"`，
   里面混着取证自己的等待）。
6. **再加锁复核后提交**（`COMMITTED`）：fence 仍是自己的才一次切换权威清单；写终态后才写兼容投影（来源账）。权威清单
   存上之后，在同一把部署锁内顺手收走被这次切换换下、此刻不再被任何记录引用的组合对象（§10）。业务域被明确
   拒绝、或渲染端已成功而常驻 Python 明确失败 ⇒ **联动恢复**：同一事务写过的文件全部按前镜像还原，还原的转换产物按旧代
   自己的分片重建原文、补验证记录后再写（`ROLLED_BACK`，`tx.linkedRecovery` 点名是谁没起来）。对不上号的记
   `RECOVERY_REQUIRED`，不盲写。

崩溃重入按事务日志与权威指针幂等恢复；所有者进程不在才允许别的会话接管（PID 复用按启动时刻判，不算还在）；过期进程的 fence
再也提交不了。**所有者进程还在就不接管**：带了等待窗时后来者放掉部署锁、在锁外等它的在途事务到终态，再按新基线重算；
`--wait 0` 没有等待窗，立即 `PENDING_TX`；等满窗口仍不到终态才有界地报 `PENDING_TX`。事务日志里的所有者租约（240 秒）
只是诊断留痕，不参与接管判定。提交分两步（事务日志终态 → 权威清单）：两步之间进程被杀，接管者或 `--recover` 按日志把这一步
补齐（盘上已是新字节，不回滚）；权威清单存不上（盘满）如实报 `RECOVERY_REQUIRED`，不笼统地报失败、更不假报成功。
`install_file` 的每一种非 `ok` 结局（写盘前失败、占用、未验、写后回读不一致）都收得有界：同事务里先写成功的文件按前镜像还原，
代次不动、不留未决，结局里点名是哪种失败；写后回读不一致且恢复不了的那种保留现场，下一次部署按 `EXTERNAL_WRITE` 点名它。
取不到一致结论返回 `UNVERIFIED`，不把超时当成功、也不盲目回写。

失败补偿的两条纪律（2026-12-24 真机上踩到后补）：

- **不在拿着同步锁的时候再取它**。写入与发布阶段（第 4 步）出任何错，补偿就在已持有 `plugin-runtime.lock` 的调用方里做，
  按还原后字节的重新发布不再取这把不可重入的锁。早先补偿自己再去取，等于自己等自己：等满 30 秒后以「另一个部署占着
  部署锁、这次没有写入任何文件」收场，而文件其实写过又还原了，事务日志停在未决。
- **结局按事务的真实状态说**。补偿做完、没有对不上的文件，才报 `ROLLED_BACK`（写入或发布阶段出错的，消息带上原始错误）。
  补偿自己没做完（拿不到 runtime 同步锁、还原时写盘出错）报 `RECOVERY_REQUIRED` 并带上原因与事务号：事务不落终态、留在
  未决表，`--recover`（或下一次部署的未决闸）按日志与磁盘现状把它接着推完，不需要人改盘。有文件被别人改写（既不是前镜像
  也不是后镜像）同样报 `RECOVERY_REQUIRED`：别人的字节原地保留，不盲写。复核提交那一步等不到部署锁时同理——文件已经
  落盘并发布，`PENDING_TX` 的消息要说清事务留在未决、接管后按回执推进，不说「没有写入」。
- **写盘前自检工具链**。本树的 `runtime_lock.publish_domain_ready` 不接受 `epoch`／`extra`（把协议文件拷进了一棵纯上游的树
  就会这样：清单发不出去，事务必然走到补偿）时直接 `ABORTED`，一个字节都不写；干跑同样过这道检查。
- `--recover --dry-run` 的预告与真接管同一判据：写入与发布都做完、盘上仍是本事务的后镜像才预告「提交」，已还原了一部分或
  发布没做完的预告「补偿」，终态已落只差权威清单的预告「收尾」。

### 3.1 结局码与退出码

退出码：`0` 已生效／等效／只读成功，`3` 待验证（离线、待验证、已替代、待重启），`1` 阻断或失败，`2` 用法错误或运行目录不存在。
`--report-json` 的旧字段（`schema_version`、`tool`、`files`、`domains`、`failed`、`blocked`、`exit_code`）保留，`protocol: "hot3"`。

| 类别 | 结局码 |
|---|---|
| ok | `ACTIVE` 已生效、`EQUIVALENT` 字节没变只更新归属、`NO_CHANGE` 空计划、`PASS`（`--verify`） |
| pending | `STAGED_OFFLINE` 宿主没运行、`UNVERIFIED` 部分回执待验证、`SUPERSEDED` 被更新的候选顶替、`RESTART_REQUIRED` 热更关闭或引导层待重启 |
| blocked | `CONFLICT`、`BLOCKED_DEPENDENCY`、`NO_PREVIOUS`、`STALE`、`EXTERNAL_WRITE`、`PROTECTED`、`NOT_ADOPTED`、`UNREGISTERED`、`DUPLICATE_UUID`、`TARGET_MOVED`、`SNAPSHOT_UNSTABLE`、`VERIFICATION_FAILED`、`PENDING_TX`、`COLD`、`UNVERIFIABLE_PRODUCT`、`STORE_FULL`、`FORK_MOVED` |
| failed | `ROLLED_BACK`、`REJECTED`、`RECOVERY_REQUIRED`、`CORRUPT`、`ABORTED` |

每个结局都带机器可读的 `code` 与人可执行的 `advice`。

## 4. 运行证据

- **业务域**：监督核按事务写回执 `.main-gen/receipts/<tx>.json`（有界保留 64），带 targetId、会话、事务号、代次、任务向量摘要、
  组／文件、实际执行摘要、健康结论；就绪目录监听（去抖 25 毫秒）让候选就绪到换代是毫秒级。启动时 epoch 高水位取回执与盘上
  清单的最大值：回执在而清单已被清掉时，同毫秒、时钟倒退都保证 epoch 严增。**回执属于写出它的那个宿主进程**（带
  `runtimeInstanceId`，事务号对不上的不认）：部署途中宿主换了 session（重启）时，上一个 session 的回执只证明「曾成功」或
  「曾失败」，不当现在的证据——曾成功的要当前 session 在用的摘要等于这次的清单才算仍有效（否则 `UNVERIFIED`，证据里
  `staleReceipt` 单列、`boot_identity_equal: false`、`hostSession.changed: true`）；曾失败的照失败补偿（同一份字节被健康
  检查否过，宁可信其有）。
- **渲染端**：注入串开头写 `window.__zusageDigest`／`__zusageTurnStatsDigest`（取自将执行的 Buffer 的 sha256）；取证逐窗口
  对账：页面里实际加载的摘要等于组合才是 `VERIFIED`，已关闭或已导航走的窗口单列，旧证据不通用。新代首个实例建成时记
  `window.__zusageBootedAt`（`{ at, _zuGen }`，整代卸载时只摘本代的）：取证据此给渲染端的直测延迟。
- **热主模块**：引导层把实际加载的摘要（`loadedHashes`）随监督核证据落盘，逐个对组合摘要。
- **常驻 Python**：服务起进程即写 `.main-gen/py-ready/<pid>-<nonce>.json`（实例 nonce、协议版本、解释器、闭包各文件的加载摘要）；
  记录里的进程此刻还在、入口与闭包摘要都等于组合才是强证据（记录只在 `<内核>/.main-gen` 存在时写；服务起来时清掉进程已
  不在的记录、留 64 份）。常驻泵在转折点写 `.main-gen/py-state.json`（在用实例换人、早退、回退一次性查询、候选失败、停掉）：
  本事务写入之后新字节的在用实例连着早退、回退一次性查询是**明确失败**（联动恢复，§3），不是「没取到证据」。
- 旧引导层只能给弱证据（代际递增、常驻进程更替）时显示待验证；别人的更新满足不了强判据（`T07`）。

## 5. 事件驱动

引导层对运行目录挂一只 `fs.watch`（`persistent: false`），去抖 50 毫秒后做与热更节拍同款的三步：渲染端资产、热主模块、常驻
Python 闭包。监听的是目录而不是各个文件：部署是「临时名＋改名」的原子替换，按文件监听在第一次替换后跟的就是已被换走的旧
inode。去重靠各自的 mtime 比较——轮询与监听谁先到都只换代一次；`hot_reload:false` 与窗口全部隐藏由同一道门挡住；建不了监听
就退回纯轮询。业务域走就绪目录自己的监听。

**一次部署宿主被触发几次**（已知边界）：去抖窗口只合并 50 毫秒内先后落盘的文件。逐文件原子替换时，落盘相隔超过 50 毫秒的
各批各触发一次（隔离实例实测：业务域文件先落盘，触发一次，此时渲染端资产还是旧的、不动；`overlay.js` 与 Python 文件相隔
几毫秒落盘，合并成一次——渲染端与常驻 Python 同时换代）。业务域只认就绪清单，不会在写入中途装配；渲染端与常驻 Python 各自
按自己的文件换代，中间有几十毫秒「新域＋上一代浮层／常驻」的窗口，与 2.x 逐文件落盘的行为一致，浮层与业务域的 IPC 契约
向后兼容使其无害。完全消除要宿主侧加发布门（冷文件），本轮没有做。

**请求通道事件驱动**（配置、主题这类前台请求）：渲染端每入队一条请求就发一条控制台标记（`console.debug("__zusage_req__")`，
控制台默认级别不显示；同一同步段里的多条在微任务里合成一条；Node 的 `console` 里 `debug` 与 `log` 是同一个函数，这种环境不发），
引导层收到就立即取一拍：窗口全部隐藏时不取（与节拍同一道门）、取件在途时只记一笔并在结束后补一拍（不并发、不丢）。1 秒节拍照旧，
是标记丢失时的兜底。隔离实例实测：改一个纯配置开关，「发出 → 渲染端应用」从 p50 647ms（其中 596ms 在等节拍）降到
p50 49ms／p95 52ms；剩下的是写配置要起一个 Python 进程（44ms）与落盘后的广播应用（4ms）。

### 5.1 渲染端就地更新

「整条重注入仅作兼容兜底」：overlay.js 的新一份与主进程内存里这一份（＝页面正在跑的那一代的源码）**只差 Token／图标两个注册表
（`ZU_TOKENS`、`ZU_ICONS`）字面量的内容**时，不重注入，就地换数据、重写 Token 样式表——实例、焦点、输入法、面板、滚动、hover
全部原样。这是「颜色走变量」的那一类 UI 调整；逻辑代码的任何改动仍然整条重注入（带状态迁移）。

- **主进程判定**（`zuLocalPatch`，纯函数）：两段在各自的文本里恰好出现一次；两段之外逐字节相同（段用序号占位、不记绝对下标：
  注册表变长不算代码变化；两段互换位置不算纯数据变化）；新字面量在空上下文里求值成可 JSON 往返的纯数据（函数、标识符引用、
  非有限数字都不算）。补丁是 JSON：`{ base: 页面起点摘要, target: 新摘要, tokens, icons }`。`turn-stats.js` 同时变了、
  主进程内存里还没有上一份（冷启动）、算不出补丁：整条重注入。
- **页面入口**（`window.__zusageLocalUpdate`，00-ui-a 分片；12 分片在实例创建时幂等挂载，整代卸载只摘本代）：核对起点摘要
  （页面正在跑的不是补丁的起点就拒绝）→ 形状校验（纯数据；进样式表声明的族里 color 是 `{host, fallback}`、其余是标量，
  不进声明的族可以按主题分档；图标片段只认画布内的绘图元素，不带外链、脚本、样式、事件处理、SMIL；会写进声明的值不能截断
  声明或引入外部资源；空对象等于没有可应用的内容）→ prepare（新样式文本先放到临时样式表上解析，规则与声明条数必须对得上）
  → 切换（注册表原地换新、对象引用不变，各处缓存的引用照旧有效；样式表重写）→ 验证（正式样式表读回）→ 失败按前值回滚 →
  回收（摘临时样式表）。成功后页面摘要换成目标、`__zusageLocalRev` 递增；取证仍按 overlay.js 的新摘要核对。
- **回退**：页面没有入口（上一代还没有）、起点对不上、页面判应用不了、求值超时——这一窗回退整条重注入。主进程内存里的
  overlay.js 已经换新：之后新开的窗口、整页重载注入的是新那一份。
- **同字节重写**（只变 mtime）：只记新 mtime，不重载。
- 隔离实例实测（30 次）：落盘 → 页面摘要换新 p50 81ms／p95 99ms；代际不变；设置面板开着、焦点在宿主输入框、草稿原样。
- 不覆盖的：主题包在分片顶层拷贝过一份 Token（05-theme-client），就地更新不回推给它，要等下一次重注入。

## 6. 常驻 Python 服务的热切换

- **闭包登记**：部署工具按已部署字节做 AST 展开写 `.main-gen/py-closure.json`（`zusage.py` 的本地依赖：`token_pricing.py`、
  `usage_stats.py`…），不靠 touch 入口。主进程盯整条闭包：只改 `usage_stats.py` 也换新。
- **预热换新**（只读且资源充足）：候选进程与旧实例短时并存，重放最近一次请求，候选首帧合法才切路由；旧请求限时排空、只结算
  一次。**首帧必须是本泵读得懂的统计快照**——对象、不带 `error`、`recent` 是数组（两套宿主的快照帧都带它）；坏帧、`error`
  载荷、别的协议的行（性能实例的 `{"zusage_stale":1}`、握手帧、数组）都按候选失败处理。切给一个读不懂的实例等于把零值当
  成功推出去，还把还在服务的旧实例一起退掉。按纪元（epoch）隔离：已退役实例的迟到帧不落缓存、不进补推基线、不推送、不通告
  （接任者随后就崩、此刻没有在用实例时同样过期）。空结算（实例没了）分两种：结算时它还是在使用实例（崩溃／超时被杀）——这是
  真正的查询失败，照旧通告；结算时它早已退役（预热换新后被回收）——按过期处理，安排补拍。
- **候选失败**：释放候选、旧实例继续服务，退避重试；连败三次退回串行重启。
- **串行**（写入型、独占型、内存受限）：停旧起新，缓存随新进程重建。
- **新字节起不来**：在用实例连着早退三次回退一次性查询并落 `py-state.json`；部署工具据此联动恢复。回退中闭包再变（回滚或
  修复）则清掉上一轮的不稳定判定重新预热——旧版可重启。
- stdout／JSON 行协议不变，旧消费者看不到多余行；不向远端或独立 MCP 套用桌面部署。

## 7. 配置

`config.json` 的写入带回**修订号**（写后规范化内容的 sha256 前 16 位）。`update_config_checked(…, expect={顶层键: 读到的那份值})`
做乐观并发：锁内逐键核对，任一键已不是读到的值就返回 `revision_conflict`、不写（CLI 非零退出但 stdout 仍是 JSON）。期望值如实
带读到的原值——键不在带 `null`，`{}` 与「不在」不相等。设置域（`domain-settings.cjs`）冲突时重读配置、按最新值重算一次，仍冲突
如实返回 `revision_conflict`——不覆盖别的窗口刚写的值，也不写回环。

## 8. Renderer 状态迁移

热更新是整条重注入（分片共享同一闭包，无法局部替换）。重注入串的开头、摘旧代之前、在**同一次脚本执行里**取旧代的 UI 快照：

```
window.__zusagePendingState = window.__zusageExportState ? window.__zusageExportState() : null;   // 有大小上限，异常即 null
<摘旧代：window.__zusageDispose()>
window.__zusageDigest = …; window.__zusageTurnStatsDigest = …;
<turn-stats 源码> <overlay 源码>
```

- **导出**（`window.__zusageExportState`，每代挂、旧代卸载只摘自己那代）：面板开合、分区、滚动、焦点与选区（面板内的稳定路径：
  `data-*` 锚，其次 tag.class 的 nth-of-type 链）、核销参数的未保存草稿（已触发 change 的，以及正在键入还没失焦的）、全部
  可编辑文本类字段的当前值（带「保存」按钮的文本框、筛选框、搜索框——按稳定路径 `fields`）。
- **认领**：新代实例按分栏身份（`pid`）或 owner 认领 `window.__zusagePendingState`，认领一次即清；别人的分栏不套用，快照原地
  等自己的分栏回来。认领到的快照扣在实例上直到导入跑过（导入排在下一只 0ms 定时器上）：这段时间里再热更新一次，导出的
  仍是这份快照而不是「面板还没恢复」的现状——后台节流的标签页里那只定时器会被拖到近一秒，连注时实测丢过状态。导入只写回与回填不同的值、不派发事件（不触发任何保存）；草稿标回 dirty；焦点只在文档仍有焦点时落回
  原元素；面板原本关着就不替用户打开。
- **输入法**：重注入前先问页面「输入法组合进行中吗」（`window.__zusageUiBusy`，只认严格的 `true`）；组合中把这一窗的重注入
  延后 400 毫秒再问，至多 300 次；在问／在等时的并发触发并入在途的一次；求值迟迟不回由 10 秒看门狗接管，迟到的回答作废；
  销毁、导航、修剪、退出都释放调度账。宿主输入框里的组合不算：重注入不碰宿主输入。
- **卸载回到基线**：整代卸载后页面的节点回到注入前的监听数，文档树上一片浮层节点都不剩——两份「每 document 一份」的样式
  表（设计 Token 样式表、「隐藏原生胶囊」规则）节点上记着在用的代际，只摘本代的。此前它们留在文档里，后者是一条没人管的
  `display:none`：插件停用／卸载后宿主原生胶囊会一直被藏着。
- 事件驱动见 §5；轮询兜底保留。

## 9. 主题场景状态迁移

同一主题下设置或运行档位变化：替换在用实例前取走它的场景状态（带版本信封 `{version: 1, themeId, config, settings, value}`），
新实例的 `mount` 收到同一个模拟对象——高度场、伙伴、铲雪车与进度都在里面，坐标变化走既有的按列重叠重采样。「哪里积雪」三个
开关在活着的模拟上原位切换（`setSnowToggles`），不清场。

不迁移的情形：换了主题；改了只在构造时生效的设置（provider 声明的 `rebuildKeys`，登记时校验并冻结副本）；状态版本不认得。
候选首帧失败、被顶替、卸载时到达的迟到回调：失败候选自己释放一次、通道不留在它手里，卸载之后到达的候选不复活主题；
prepare 阶段就失败的候选不触碰在用场景。FrostRink 的诊断带 `sceneBuilds`／`sceneElapsed`（场景重建次数与耗时），用来判断
设置变化有没有引起整场景重建。主题锁只读记录（`--theme-root`），撤销只对账不改写。原生外观（`builtin.native`，关主题）
  不是主题包：运行时层如实回绝、零 `provider.create`，在用实例恰好释放一次，之后再开回主题从零重建、不迁移关之前的状态；
  状态里如实显示要的是哪个外观（`requested`），哪一步回绝都一样。

## 10. 回收与保留上限

两步回收：`--gc` 把此刻不可达的对象写进计划并记下各自第一次被判为不可达的时刻；`--gc --apply` 在部署锁内重算根集，只删
「上一份计划里就有、进计划已满宽限期（缺省 600 秒，最小 30）、此刻仍是垃圾、形状完好的自有对象」。

根集＝权威清单、全部修订（可撤销链）、未决事务里出现的一切对象摘要——记录里出现过的都算可达，宁可多留。终态事务日志与
幂等请求只是历史与回放用的报告，不钉住对象。任何一份根记录读不出就一个都不删（`CORRUPT`）。

**提交后随手收走**：每次提交在部署锁内把「上一代组合里、新组合与全部修订与未决事务都不再引用」的对象直接删掉（通常是上一代
的转换产物，5MB 级）。回滚与紧急回退按修订链重新构建产物，接管与补偿只读未决事务自己的前后镜像，谁都不再读旧产物；不收的话
每发一次 `overlay.js` 对象库就净涨 5MB，缺省上限 2048MB 在一百多次发布后就撞满、回收也救不回来（被修订与日志钉住）。修订里
不存产物级快照（§1）之后，对象库大小只与基线、在用组合、修订的分片增量有关，不随发布次数增长。`--verify` 按同一口径核对：
权威清单、全部修订、未决事务引用的对象必须齐。宽限期是给无锁组合中的写者留的：刚写进对象库、还没来得及写进记录的字节不会
满宽限期。候选激活、回滚把计划里的对象接回来时，锁内二次校验会留下它。崩溃写者留下的对象临时文件按名字即可证明归属，过宽限期
后清掉；被硬链接的对象不碰，留人工核对。

保留上限（`--gc --gc-cap-mb N`，写进权威清单 `limits.objectStoreBytes`，缺省 2048 MB）：写操作之前过闸，超限先就地回收（只删
过了宽限期的垃圾），仍超限则 `STORE_FULL` 拒绝新写。并发读者、低磁盘、Windows 占用、断电都不会损坏活动代——回收只删不可达对象。

有界保留：终态事务日志 200 份、按事务的回执 64 份／组、常驻 ready 记录 64 份；`--verify` 按精确的对象引用集核对**全部**修订与
事务日志（回滚链、上一个修订引用的对象丢了不能还报 `PASS`），`PASS` 属 ok、退出码 0。`--prune-backups`／`--drop-stale-origins`
与协议动作同跑时照旧生效（作收尾步，报告的 `cleanup` 里列出）；`--watch --prune-backups` 每批提交后按既有保留规则收备份。

## 11. `--watch` 与 `--preview`

- `--watch`（默认关闭，不改任何配置）：按固定间隔看**本树已登记的输入**（分片与源码；生成物——根目录的产物、`__pycache__`——
  不在监听面里）。变了先等它静默（指纹相同且满静默窗，缺省 0.4 秒）——连续保存合成一批；一批就是一次普通的协议发布，发布
  期间的新改动留到下一批，不和在途的抢。试过的输入不再自触发（成败都一样）；只是部署锁被占（`PENDING_TX`）时隔 2 秒原样重试。
  Ctrl-C／SIGTERM 排空在途的一批后退出，退出码取最后一批。每批的进度行实时打出，结束时写一份汇总报告。每批都重新过
  保留上限闸；显式带 `--prune-backups` 时每批提交后按既有保留规则收 `.pre-*` 备份（长会话只增不减），不带就不动备份。
- `--preview`：只对带隔离标记（`.main-gen/hot3-preview.json` 且 `"isolated": true`）的显式 `--runtime` 测试根发布；默认运行目录是
  共享实例，预览不得指向它，哪怕它带着标记。预览不探真实宿主、不等取证、不查常驻进程。

## 12. CLI 速查

```bash
D="python3 -B scripts/deploy_hot.py"

# 采纳：先看 shadow 盘点（哪些文件会成为基线、哪些被封存为 legacy），再采纳
$D --migrate --dry-run
$D --migrate --reason adopt-2026-12

# 发布：先干跑看将写什么、联动影响与冲突，再带原因发布（不带 --reason 不写盘，采纳前后同一条纪律）；--request-id 防重复提交
$D --dry-run
$D --reason issue-483 --request-id issue-483-1
$D --reason issue-483 --files zusage.py                    # 只发这几个文件（业务域文件自动补齐全组）

# 只读诊断
$D --status              # 代次、任务向量、各任务修订、drift、未决事务、待重启原因、主题锁（给了 --theme-root 才记）
$D --conflicts           # 各任务最新候选的 shadow 组合与冲突单元、依赖阻断
$D --verify              # 可达对象完整性、磁盘投影与活动组合、业务域在用代摘要

# 任务操作（写操作都要 --reason；--expect-revision 防止基于过期的活动修订操作）
$D --rollback --reason revert-483                        # 本任务退回上一个修订
$D --rollback wt-b --to r3f0… --reason revert-b          # 指定任务与目标修订
$D --suspend wt-b --reason pause-b                       # 停用（贡献移出组合，修订保留）
$D --resume wt-b --reason back-b
$D --undo-last --reason emergency                        # 紧急回到上一可信组合

# 依赖：本修订依赖对方的活动修订；对方换了修订即阻断（BLOCKED_DEPENDENCY，带最小影响链）
$D --reason stack --depends wt-a

# 外部字节：运行目录里有不属于任何已知写方的字节时，显式接受某文件的外部字节做三方移植
$D --reason take-hotfix --accept-drift quota-client.cjs

# 回收与保留上限
$D --gc --dry-run                      # 只看不写计划
$D --gc                                # 写计划（宽限期从这一刻起算）
$D --gc --gc-apply                      # 满宽限期后执行（--gc-apply 须与 --gc 同传）
$D --gc --gc-cap-mb 1024               # 调整保留上限

# 监视与预览
$D --watch                             # 持续发布本树的改动（Ctrl-C 排空后退出）
$D --watch --prune-backups              # 同上，每批提交后按保留规则收备份（不带就不动备份）
$D --preview --reason try --runtime /tmp/zusage-preview   # 隔离预览根（须先写隔离标记）
```

`--report-json PATH` 留证；人读输出列出结局、基线、任务、修订、事务、逐文件前后摘要、证据、冲突、建议与分阶段耗时。
`--wait N`（缺省 90）也是「别的会话的事务在途时最多等多久」：等到它到终态就按新基线重算后照常发布，等满仍不到才 `PENDING_TX`。

## 13. 恢复手册

| 现象 | 做什么 |
|---|---|
| `PENDING_TX`：上一个事务还没到终态 | 等它结束；所有者进程已不在时 `$D --recover --dry-run` 看会怎么做，再 `$D --recover` 按日志推进到终态（接管换 fence，过期写者从此提交不了） |
| `RECOVERY_REQUIRED`：日志与磁盘现状对不上 | 工具没有自动改写。按 `--status` 给出的事务号与文件清单人工核对；确认运行目录该回到哪一代后 `--recover`，或从备份 `.pre-<原因>-<时间戳>-<文件>` 还原。**消息里有「失败补偿没有做完」的**是另一类：占用解除（整包可信同步做完）或故障排除（盘满、权限）后直接 `$D --recover`，接管会接着还原与重新发布，不用改盘；盘上有被别人改写的文件时那种才需要人工核对 |
| `EXTERNAL_WRITE`：运行目录里有外部字节 | `$D --status` 看 drift；确认来源后 `--accept-drift --files <文件> --reason <原因>` 封存，或把它还原成活动组合。未知写方受保护，不要强行覆盖 |
| `CONFLICT`（内容类） | 在本树合并对方任务的改动（或在对方树里合并本树改动）再发布；运行目录保持上一代 |
| `IPC_DUPLICATE`／`ABI_MISMATCH`／`ID_MISMATCH`／`RESOURCE_EXCLUSIVE` | 改掉撞名的一方（动作名／域 id／abi）再发布；运行目录保持上一代 |
| `BLOCKED_DEPENDENCY` | 看影响链；要一起回退显式加 `--with-dependents` |
| `NO_PREVIOUS` | 该任务没有可回退的历史修订（首次发布，或 legacy 封存层）；要移除贡献用 `--suspend` |
| `STALE` | 任务的活动修订已不是 `--expect-revision` 指定的那个：先 `--status` 看当前修订再决定 |
| `FORK_MOVED` | 工作树分叉点变了、上一版贡献无法证明已被包含：贡献保持现状。要退掉用 `--rollback`／`--suspend`；要按新分叉点重发，从当前基线提交重新拉工作树、只带还没进上游的那部分 |
| `UNVERIFIABLE_PRODUCT` | 运行目录里该产物是整体封存的遗留字节：先用可信同步把它对齐到某个提交的构建，再发布 |
| `ROLLED_BACK`（含联动恢复） | 有文件没写成功，或渲染端成功而 Python／业务域没起来：已按前镜像还原，运行目录保持上一代。看 `evidence` 里是谁没起来，修好再发 |
| `STORE_FULL` | `$D --gc` 写计划、满宽限期后 `$D --gc --apply`；或 `--gc --gc-cap-mb` 调高上限 |
| `CORRUPT` | 协议文件或对象损坏、越界、是符号链接：拒绝执行。坏对象原样留着（修复靠人工删掉后重放），不要手改 `store.json` |
| `RESTART_REQUIRED` | 文件已落盘，热更关闭或引导层待重启：完全重启后装配 |
| 运行中的那一代有问题，要立刻退回 | `$D --undo-last --dry-run` 看会回到哪一代，再 `$D --undo-last --reason emergency`；只退单个任务用 `--rollback` |

「查看」全是只读（`--status`／`--conflicts`／`--verify`／`--gc --dry-run`／各写操作的 `--dry-run`），不注册任务、不创建运行目录
状态、不清理。「暂停」是 `--suspend`（单个任务）；「恢复」是 `--resume`；「撤销」是 `--rollback`／`--undo-last`。停用新机制前先排空
并投影最后可信组合，禁止简单删除 `.main-gen/hot3`。

## 14. 按影响范围选测

| 改了什么 | 必跑 |
|---|---|
| `scripts/hot3.py`、`scripts/deploy_hot.py` | `python3 -B -m unittest tests.test_hot3 tests.test_deploy_hot` |
| `main-supervisor.cjs`、`inject-main.cjs`（冷文件） | `node --test tests/main-supervisor.test.cjs tests/inject-main-runtime.test.cjs tests/inject-main-lifecycle.test.cjs tests/inject-main-hot3.test.cjs`，外加 `scripts/kernel_loaders_corpus.json` 列出的内核消费方（`python3 -B scripts/check_kernel_corpus.py --write` 重生成） |
| `domain-stats-pump.cjs`、`zusage.py`、`token_pricing.py`、`usage_stats.py` | `node --test tests/stats-pump-hot3.test.cjs tests/inject-resmon.test.cjs`；`python3 -B -m unittest tests.test_serve_stdio tests.test_usage_mcp_stdio tests.test_workbuddy_plugin`（改了 `zusage.py` 记得 `python3 -B scripts/sync_workbuddy_plugin.py`） |
| `runtime_lock.py`、`plugin-updater.cjs`、`domain-settings.cjs`（配置） | `python3 -B -m unittest tests.test_config_transactions`；`node --test tests/runtime-lock.test.cjs tests/plugin-updater.test.cjs tests/inject-auto-reset-prefs.test.cjs` |
| `src/overlay/**`（渲染端状态迁移） | `python3 -B scripts/build_overlay.py && python3 -B sync_plugin.py`；`node --test tests/overlay-ui-state-migration.test.cjs tests/inject-main-hot3.test.cjs`，外加 `tests/overlay-*.test.cjs`、`tests/inject-*.test.cjs`（真机几何套件除外） |
| `src/theme-pack/**`、主题运行时 | `node --test tests/theme-state-migration.test.cjs tests/theme-pack-*.test.cjs tests/overlay-theme-*.test.cjs` |
| `scripts/check_impact_rules.json` | `python3 -B -m unittest tests.test_impact_rules_contract tests.test_kernel_loaders_corpus` |

日常只跑定向单测＋`python3 -B scripts/check_all.py --quick`（或 `--dev`）；发版前才跑全量。

## 15. 文件台账

新增：

| 文件 | 说明 |
|---|---|
| `scripts/hot3.py` | 组合协议：存储、冻结、组合、事务、任务操作、诊断、回收、监视 |
| `tests/test_hot3.py` | 协议回归（真 Git 仓与工作树、临时运行目录、监督核替身与真监督核） |
| `tests/inject-main-hot3.test.cjs` | 引导层的热更新调度与目录监听 |
| `tests/stats-pump-hot3.test.cjs` | 常驻 Python 服务的热切换与状态记录 |
| `tests/overlay-ui-state-migration.test.cjs` | 渲染端状态迁移 |
| `tests/theme-state-migration.test.cjs` | 主题场景状态迁移与候选失败处理 |
| `specs/hot-update-3.md` | 本文 |

修改（冷文件标 ❄）：`scripts/deploy_hot.py`（协议开关与出口）、`scripts/hot_evidence.cjs`（读加载摘要）、`inject-main.cjs` ❄
（加载摘要、目录监听、热更新调度、状态迁移前缀）、`main-supervisor.cjs` ❄（按事务的回执、epoch 高水位、清单可选字段）、
`runtime_lock.py`（清单可选字段、epoch 取高水位、配置修订号与乐观并发）、`plugin-updater.cjs`（配置桥带 expect）、
`domain-settings.cjs`（冲突重算）、`domain-stats-pump.cjs`（闭包监视、预热换新、纪元隔离、状态记录）、`zusage.py`（ready 记录）、
`src/overlay/03-deterministic-turns-and-verbs.js`、`06-instance-dom-and-styles.js`（VERSION）、`12-instance-mount-and-boot.js`、
`src/theme-pack/snowtale/{02-core,03-runtime,10-snow-physics,15-snow-pack}.js`、`src/theme-pack/frostrink/20-scene-host.js`、
`scripts/check_impact_rules.json`、`scripts/kernel_loaders_corpus.json` 与对应测试。

冷文件变更与下次启动验收：`inject-main.cjs`、`main-supervisor.cjs` 改了，完全重启后才生效——重启后看
`.main-gen/evidence.json` 的 `protocol: 2`、`loaded` 摘要与 `.main-gen/receipts/` 出现，页面里 `window.__zusageDigest`
等于运行目录 `overlay.js` 的 sha256。

## 16. 已知边界

- 基线固定在采纳时的提交：主干前进了而运行目录基线没跟上时，任务的贡献仍相对旧基线计算（§2.3）。把基线迁到新提交需要
  另立的再采纳操作，不在本协议范围内。
- 整体封存的遗留转换产物上做不了可验证的合并（§2.1）。
- 修订（分片增量）是可撤销链、永久保留：对象库每次发布的净增长约等于改动分片的大小——单分片改动一次约 0.15MB，把全部
  105 个分片都改一遍的一次发布约 9MB（基准实测 570 多次发布后 187MB）。只改几个分片的日常发布离 2048MB 的缺省上限很远；
  长期高频地全量改写分片时用 `--gc` 看总量，必要时 `--gc --gc-cap-mb` 调高。
- `--rollback` 只能退到激活历史里更老的修订（`history` 深 64）；更早的修订仍在修订链上，但要点名 `--to` 才去得了。
- 跨组原子性依赖读者按同一份就绪清单绑定已验字节；旧引导层不认识协议字段时不暴露半套规范路径，按待重启处理。
- 首次安装新冷核不承诺零重启。
- 不承诺任意两个相反行为同时运行：可判定冲突只拒绝候选，继续用旧修订。
