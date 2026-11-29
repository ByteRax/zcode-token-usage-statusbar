# 全量回归证据（2026-11-29，七轮）

- 运行方式：看门狗入口（进程树内存上限 2048MB、整树 SIGKILL），Node 与 Python 两套分开跑、都显式传命令（Node 为 `node --test --test-reporter=tap tests/*.test.cjs`，在本工作树展开通配）；工作树基线 `fork/main` d2adf4a + 本批未提交改动；开发机 Node v26.9.0、Python 3.14.7、macOS 27.0.1。
- **入口陷阱**：借来的看门狗脚本不带命令直接跑时，Node 清单绑定在它自己所在的工作树（`test-runaway-guard`），2026-11-29 17:00 这样跑过一次，十分钟后发现并停掉，不计入证据。下表四轮的 TAP 里用例位置都指向本工作树（`.worktrees/resource-center/tests/…`），已逐轮核对。

| 轮次 | 被测构建 | 原始输出 |
|---|---|---|
| 15:27 | `overlay.js` `aa711d613385f734`、`inject-main.cjs` `7e8d35a4e2e78ea6` | `node-all-20261129-1527.tap.gz`、`python-all-20261129-1527.log.gz` |
| 17:13 / 17:17 | `overlay.js` `6389b4c24c73f2dd`（3188975 字节）、`inject-main.cjs` `639d253745a9f544`——与插件副本、主客户端运行目录逐字节一致 | `node-all-20261129-1713.tap.gz`、`python-all-20261129-1717.log.gz` |
| 20:51 / 20:55 | `overlay.js` `53b4cb2bce12c17f`（3190262 字节，修掉「关总开关后观测停不掉」之后的构建）、`inject-main.cjs` 仍是 `639d253745a9f544` | `node-all-20261129-2054.tap.gz`、`python-all-20261129-2055.log.gz` |
| **22:09 / 22:14（最终）** | `overlay.js` `fa65f6015ddf0588`（3192732 字节，再修掉「Tooltip 页签点击没反应」）、`inject-main.cjs` 仍是 `639d253745a9f544`——与插件副本、主客户端运行目录逐字节一致 | `node-all-20261129-2212.tap.gz`、`python-all-20261129-2214.log.gz` |
| 22:49 / 22:52 | `overlay.js` `50cbf3f12f32a2ba`（独立总开关的初版，启动链未修；没有部署） | `node-all-20261129-2249.tap.gz`、`python-all-20261129-2252.log.gz` |
| 23:32 / 23:33 | `overlay.js` `03d143f069059ae3`（3195319 字节：再去掉顶栏可用宽度的 620px 上限），与插件副本逐字节一致；运行目录是它的超集 `8368fa268c1306f3` | `node-all-20261129-2332.tap.gz`、`python-all-20261129-2333.log.gz` |
| **23:14** | `overlay.js` `489ab01d49148185`（3194974 字节：独立总开关 + 审查修复），与插件副本逐字节一致。**主客户端运行目录部署的不是它本身**，而是它叠加在并行会话 v499 上的超集 `f273739117c2b14c`（见 `../independent-switch/README.md` §6）；`inject-main.cjs` 仍是 `639d253745a9f544` | `node-all-20261129-2314.tap.gz`、`python-all-20261129-2314.log.gz` |

## 结果

| 轮次 | 套件 | 用例数 | 通过 | 失败 | 跳过 | 用时 |
|---|---|---|---|---|---|---|
| 15:27 | Node（143 个文件） | 3502 | 3496 | 3 | 3 | 196 秒 |
| 15:27 | Python | 1646 | 1646 | 0 | 15 | 87 秒 |
| 17:13 | Node（144 个文件） | 3554 | 3547 | **2** | 5 | 197 秒 |
| 17:17 | Python | 1647 | 1647 | **0** | 15 | 88 秒 |
| 20:51 | Node（144 个文件） | 3559 | 3552 | **2** | 5 | 195 秒 |
| 20:55 | Python | 1647 | 1647 | **0** | 15 | 88 秒 |
| 22:09 | Node（144 个文件） | 3562 | 3555 | **2** | 5 | 195 秒 |
| 22:14 | Python | 1647 | 1647 | **0** | 15 | 88 秒 |
| 22:49 | Node（144 个文件） | 3565 | 3555 | 5 | 5 | 210 秒 |
| 22:52 | Python | 1647 | 1647 | **0** | 15 | 92 秒 |
| **23:14** | Node（144 个文件） | 3572 | 3565 | **2** | 5 | 198 秒 |
| **23:32** | Node（144 个文件） | 3573 | 3566 | **2** | 5 | 197 秒 |
| **23:33** | Python | 1647 | 1647 | **0** | 15 | 92 秒 |
| **23:14** | Python | 1647 | 1647 | **0** | 15 | 93 秒 |

四轮的失败数是同样的 2 个（后三轮都是），都在 `overlay-pill-theme.test.cjs`（父子两例：`dual theme browser behaviour (isolated fixture)`）：`horizontal alignment: three choices…(v226)` 断言 `flex-start`，实测 `flow-start`。本机 Chrome 158 把 `justify-content: flex-start` 序列化成 `flow-start`，是环境红；本批没有改这个文件，也没有改它覆盖的代码路径；主工作树单跑同样 2 败。

22:49 那轮是 5 个失败：多出的 3 个在同一个文件的「pill layout safety browser regressions」两个子项（`bars did not mount`，各约 8.5 秒等不到挂载）。那一轮与八路审查代理同时跑；单跑该文件全绿，23:14 那轮全量里也通过——判为负载抖动，原始日志照留。

**跳过的一直是这 5 个**（除 15:27 那轮没有屏蔽活体用例外都相同）：

- 2 个是**有意屏蔽**的活体用例：`overlay-git-geometry` 与 `overlay-quota-geometry` 里连真实 ZCode 窗口（9229）并改视口的两例。跑的时候用户正在用窗口，所以在 PATH 最前面放了一个只拦 `127.0.0.1:9229` 的 `curl` 垫片，让它们按「ZCode CDP 9229 未运行」跳过，没碰用户的窗口。15:27 那轮没有屏蔽：其中 `overlay-git-geometry` 的活体一例失败（`chip stays inside the leading budget at 640px (513.1 > 359)`），这是连真实窗口的用例随窗口状态与机器负载抖动，同一构建单跑 4 次全绿；两轮的活体结果不可直接比较，也没有做同活体状态下新旧构建的失败率对照。
- 另 3 个是既有的环境门控：Windows 专属的 CLI 回退链冒烟、win32 挂载前缀、真机七采集器冒烟（`ZUSAGE_SYSMON_REAL=1` 才跑）。

Python 的 15 个跳过为平台 / 环境门控用例（Windows 收尾、真实宿主 CLI、需外部凭据等），与本批无关。

## 一致性检查（最终构建）

- `python3 scripts/check_all.py --quick`：语法检查 7 项、构建与副本一致性 5 项，全部通过。
- `python3 sync_plugin.py --check`：插件副本与根文件一致；`--verify-manifests`：6 处分发清单一致。
- `scripts/build_overlay.py|build_quota.py|build_puller.py|build_sysmon.py --check`：四个拼接产物逐字节一致。
- `node --check`：`overlay.js`、`inject-main.cjs`、`quota-client.cjs`、`model-puller.cjs`、`sysmon-client.cjs`、`turn-stats.js`、`plugin-release.cjs` 全部通过。

## 当天锁定的回归

### 上午到下午（最终一轮真机验收之前的修复）

| 锁定的行为 | 用例 | 变异 |
|---|---|---|
| 顶栏可用宽度不扣自身 / 360px 图标入口 / 迟滞按有效可用宽度 | `overlay-resmon-topbar.test.cjs`「可用宽度不扣自身」「窄窗 360px」 | 3 路全杀 |
| 档位容差 +1、迟滞负向、写入后溢出复核、根右外边距 8px | 同上「档位容差 +1」「24px 迟滞负向」「溢出复核」 | 4 路全杀 |
| 可用宽度从标题簇左缘起算（行首 232px 左侧区域） | 同上「标题簇前有左侧区域」 | 减 lead 即红 |
| Tooltip 盒模型 border-box | `overlay-resmon-tooltip.test.cjs`「壳与骨架」 | 删 box-sizing 即红 |
| rcDelta 双时钟差分门、NaN 清洗 | `sysmon-client.test.cjs`（两块）、`sysmon-system.test.cjs` | 4 路全杀 |
| 趋势「单位一致才同轴」 | `overlay-resmon-tooltip.test.cjs`「趋势同轴守卫」 | 守卫恒真即红 |
| 设置页版本徽标闭合标签不被转义 | `overlay-resmon-settings.test.cjs`「maintenance 版本徽标」 | 退回即红 |
| 非包装类补丁过宿主验证门 | `overlay-perf-patches.test.cjs`「宿主验证门覆盖非包装类补丁」 | 五个分支逐个去门均红 |
| Electron 归档感知 fs 下读 asar 本体 | `inject-resmon.test.cjs`「EISDIR 时经 original-fs 读归档本体」 | 退回 fs 即红 |
| asar 扫描按归档身份缓存（不变不重读，变了重扫） | `inject-resmon.test.cjs`「归档身份不变时复用上次结论」 | 去掉缓存 / 缓存不看身份 均红 |

### 下午到傍晚（需求覆盖审计与三份审查之后）

| 锁定的行为 | 用例 | 变异 |
|---|---|---|
| 探针手动取消：同窗取消并杀子进程、探针请求回 `cancelled`、迟到回调丢弃、按窗隔离、同窗在途拒绝、结算后在途表清空、同步回调不留残项、被拒的尝试不盖频控戳 | `inject-resmon.test.cjs`（新增 7 例） | 9 路全杀（M1–M8、I9） |
| 渲染端取消：忙态、禁用按钮、重渲染保留、取消后不回写、取消与结果赛跑、双取消迟到应答（忙态守卫）、兜底由请求参数推导、主进程超时回执同一句、结果带时刻、忙态再点不改「正在取消…」 | `overlay-resmon-settings.test.cjs`（新增 13 例） | S1–S7、S10–S12、S13–S17 共 14 路全杀 |
| 顶部入口原因：七种状态随决策转换；开关刚翻转时读不到过时的原因（归一为 pending）；配置读不到单列；移动模式；状态行随周期同步原地刷新；兜底分支只给中性文案 | `overlay-resmon-topbar.test.cjs`「顶部入口原因」、`overlay-resmon-settings.test.cjs`「显示页」两条 | B1、B2、B4、B5、B7–B11 共 8 路全杀；B3 是等价变异（`zuRcTopDecide` 的空列表防御分支走不到，审查 18 双重确认）；B6 随实现改为单一事实来源后不再是变异点 |
| 补页差分：更小的行 id + 视口锚行在内容里下移才记；上下滚动、上方内容变高、底部追加不记；置顶补页、锚行挤出、切会话、换时间线元素、非数字 id | `overlay-perf-observe.test.cjs`「补页差分」系列（新增 6 例） | N1–N4、N9、N11 共 6 路全杀 |
| 补页计数与包装上报：尾随窗按单调时钟、失败不计、往返合并后活动记录退回；包装上报的时延 / 成败 / 行数 / 触发分类、显式参数记 unknown、观测键关闭时不上报、不改返回值 | `overlay-perf-observe.test.cjs`「切换后 30 秒」「包装上报」、`overlay-perf-patches.test.cjs`「loadOlder 包装观测上报」等 | N5–N8、N10、O1–O9、P1–P8、P7、P8 共 20 余路全杀（M4「扫不出结论也缓存」是等价变异，已简化实现） |
| 报告「性能关联事件」按真实事件形状渲染 | `overlay-resmon-report.test.cjs` | R1、R2 均红 |
| 浅色主题弱化文字对比度 ≥ 4.5:1 | `overlay-resmon-topbar.test.cjs`「U06 深浅色对比度」 | B12 红 |
| 四批用例缺口补丁（图标几何、明细排序、发布包不含声明文件、稳定组 3 秒 / 30 秒、LoAF 不归 guest、quiet 400、预设载荷键、外部入口零调用、双 pane 双窗隔离、重订阅、帧间隔四档、A/B 配对与单范围、数量档 1 / 3 / 6、长值 nowrap、英文快照、浅色 × A / B 皮肤） | 见 `gap-patches/` 下四份说明与补丁原文 | 各自说明里逐项列了变异与红绿结果 |

### 夜里（真机验收带出的修复）

| 锁定的行为 | 用例 | 变异 |
|---|---|---|
| 关总开关后不来帧，对账拍一拍之内补丁全撤并撤净包装；重开不等帧就装上 | `overlay-perf-patches.test.cjs`「对账拍：总开关关闭后不来帧…」 | M1 去掉对账拍里的同步即红；M3 把同步挪到顶栏对账之后也红（本沙箱没有顶栏分片） |
| 帧照常到达时对账拍不重复拆装（签名未变即返回） | 同上「帧照常到达时不多拆装」 | 等价性用例（删同步不会红，防的是对账拍引入抖动） |
| 总开关关着时不算 store 换代签名 | 同上「…不算 store 换代签名」 | M2 去掉 `master &&` 即红 |
| 总开关关着时不发外部 lagfix 检测与静态扫描 | 同上「…不发外部 lagfix 检测与静态扫描」 | M4 检测拍不看总开关即红 |
| 整份产物：关总开关后不发帧、只走对账拍，观测器停、再走几拍不反复启停、重开即启 | `overlay-lifecycle.test.cjs`「perf-observe master off without a frame」 | M5 **打在 `overlay.js` 产物上**（去掉对账拍里的同步）即红 |

### 夜里（用户手点带出的第二个修复）

| 锁定的行为 | 用例 | 变异 |
|---|---|---|
| 页签真实点击：按钮拿到焦点后照样切过去，焦点落回新页签；之后后台刷新照常重建并保留焦点 | `overlay-resmon-tooltip.test.cjs`「页签真实点击…」 | 回到「焦点在浮层内一律冻结」即红；去掉焦点归位即红；按钮也当表单控件即红 |
| 图钉 / 时段 / 下拉框：焦点在控件上时用户动作照常重建并归位 | 同上「图钉 / 时段 / 下拉框…」 | 改下拉框不带用户标记即红 |
| 焦点在下拉框上时后台刷新冻结，但 API 切页签照常 | 同上「签名幂等…」（改）、「焦点在下拉框上时…」 | 后台刷新完全不冻即红；API 切页签不带用户标记即红 |

说明：页签 / 图钉调用点的用户标记对按钮是冗余防线（按钮上后台刷新本来也重建），去掉不红，属等价变异。

- V1 采样器逐字保留：新 `sysmon-client.cjs` 对 v497 基线全量 diff，基线 612 行里只有 4 行不同——1 行段落注释，另 3 行各多一个钩子调用且在 `rc` 缺席时为空操作（`if (rc) syncV1Samples()` 两处、`kickExtras()` 一处）。

### 深夜（独立总开关：规则变更与审查带出的两个修复）

规则见 `../independent-switch/README.md` §1，审查原文在 `../independent-switch/review/`。

| 锁定的行为 | 用例 | 变异 |
|---|---|---|
| 总开关只看 `cfg.enabled`：`zuRcMasterOn` 的实现本体 | `overlay-lifecycle.test.cjs`（整份产物）「a brand-new profile…」等；`overlay-perf-patches.test.cjs`（装载 zz-boot 分片的用例） | 实现改成恒真 / 恒假 / 读回 `state.show.sysmon` 即红 |
| 迁移：v2 配置缺 `enabled` 按开迁移；显式布尔照用；v1 / 无配置为关；新用户默认关；旧 `location` 键被丢弃 | `overlay-resmon-registry.test.cjs`「总开关 enabled…」「默认配置…」「归一化…」 | 迁移分支去掉、改恒开、v1 配置也按开、默认值改开、删掉 `delete out.location` 均红 |
| 配置在注入后原样回来（v2 缺键迁移为开并保留全部 V2 键；显式 true / false 各自保留）——真实的启动链 | `overlay-lifecycle.test.cjs`「config survives injection」两例 | 升级句退回用内存里被 V1 剥过的对象即红；重读时读错键即红 |
| 在状态条「系统状态」设置卡里改阈值 / 改指标，总开关、皮肤与 schema 版本不被写丢；改旧键时规范键同步；落盘的内容同样保留 | `overlay-lifecycle.test.cjs`「editing the status-bar System status card…」；`overlay-sysmon.test.cjs` 源码契约（运行期不得出现 V1 落配置） | 三处写路径逐处退回 V1 归一化、运行期归一化恒走 V1、去掉规范键同步均红 |
| 设置页总开关经 `zuRcSetCfg` 写 `cfg.enabled`，不碰 `state.show.sysmon`；被拒时复选框回退；兜底配置总开关为关；没有「展示位置」行 | `overlay-resmon-settings.test.cjs`「总开关：…」「总开关写入被拒时…」「注册表分片缺场兜底…」「change 简单开关…」 | 不写配置、写回旧开关、被拒不回退、兜底改开、重新加回 `.zu-rc-loc` 处理均红 |
| 门面 `master(on)` 写 `cfg.enabled` 并返回实际状态 | `overlay-lifecycle.test.cjs`「a brand-new profile…」 | 改回写 `state.show.sysmon`、返回值不读实际状态均红 |
| 状态条那一格不再被顶栏抑制（`sysmonFaceHtml`、精简 chip）；分栏采样意愿里资源中心与那一格互不相干；远端分栏不单独触发采样 | `overlay-resmon-hooks.test.cjs` | 三处逐一加回互斥、分栏意愿复加旧开关门槛、去掉远端判定均红 |
| 门面的采样意愿（真实 `zuRcWantsSamples`）：总开关关着时顶栏 / Tooltip 的意愿都不算数；`location` 不参与判断 | `overlay-resmon-hooks.test.cjs`「zuRcWantsSamples（真实实现）」 | 门读回 `state.show.sysmon`、复加 `location` 判断均红 |
| 顶栏 / Tooltip / 观测 / 补丁的总门；`zuRcTopWants` 的守卫在没来得及对账时也立即答「不要」 | `overlay-resmon-topbar.test.cjs`、`overlay-resmon-tooltip.test.cjs`、`overlay-perf-observe.test.cjs`、`overlay-perf-patches.test.cjs` | 五处逐一读回 `state.show.sysmon` 均红；守卫单独去掉即红 |
| 挂载态对账与挂载脉冲已删除，产物与分片里不残留 | `overlay-resmon-hooks.test.cjs`「挂载态对账已删除…」 | 在对账拍里复挂 `zuRcMountSync` 即红 |
| 顶栏可用宽度不封顶：宽窗口下全部指标都显示、不折叠、完整档；标题预留 200 与边距 28 照旧，窄窗照常折叠 | `overlay-resmon-topbar.test.cjs`「宽窗口不被 620 封顶…」（对照：同一配置在 avail 620 时确实要折叠） | 把 620 封顶加回去即红；把标题预留改成 48 即红（另有一批既有用例同时变红） |
| 面板重建与 `syncPanel` 的通用复选框回填跳过资源中心分区 | `overlay-resmon-hooks.test.cjs`「面板重建的通用复选框回填…」 | 两处分别去掉跳过均红 |

变异共 40 条不同的变异，全部击杀：读产物的测试（生命周期、门面钩子、sysmon）对应 24 条打在 `overlay.js` 上；读分片源码的测试（注册表、设置页、顶栏、Tooltip、观测、补丁）对应 19 条打在各自分片上（有 16 条两边都打了一遍）。清单与结果：`../independent-switch/review/mutation-spec.py`、`mutation-result.json`、`mutation.log.gz`。跑完产物与分片都逐字节还原。

### 11-30 凌晨（应用范围 = ZCode 进程树；磁盘 I/O 助手段错误的修复）

规则见 `specs/app-scope-process-tree.md`；这一批**没有走独立审查**，由 72 条变异、最终全量与主窗口只读核验锁定。

| 锁定的行为 | 用例 | 变异 |
|---|---|---|
| 进程表解析（`ps` 的累计 CPU 时间格式、可执行名取基名、`/proc/<pid>/stat` 的 ppid 与 starttime）与按父进程号求树（孤儿 / 无关进程不算、有界防环） | `sysmon-electron.test.cjs`「进程树：ps 累计 CPU 时间格式…」「进程树：/proc/<pid>/stat 行解析…」 | 分钟不乘 60、求树改成全表、树根改成 1、starttime 清空、ppid 置 0均红 |
| 逐 pid 差分：新进程本拍不计、消失出表、计数倒退只跳过该进程、不整拍重置 | 「逐 pid 差分——新键本拍不计…」「进程树：新进程本拍不计下拍计…」；「cpu / memory / processes:electron 按 ZCode 进程树统计…」 | 去掉倒退守卫、新进程时整拍清零、基线不按树过滤（夹具里无关进程的 CPU 在第二张表里会变，数值直接偏）、Electron 键退化成 pid、二次除核数、不拿 Electron 精确累计覆盖 ps 值均红 |
| 同窗复用回 loading、没有任何进程有基线回 loading | 既有「同窗复用」用例；「cpu / memory / processes:electron…」 | 去掉 `reusedWin` 分支、去掉 `!diff.counted` 分支均红 |
| 进程表取不到（命令报错、成功但零行或全是垃圾行、win32）当拍退回仅 Electron 自身进程并标 coverage | 「进程表：进程表取不到时当拍退回…」 | coverage 恒报 process-tree、零行也标可用、在途探测不再共享均红（「ps 成功但零行」是变异跑出的真存活后补的用例） |
| 进程表全表 CPU 同口径（窗口差分），非 Electron 行只带可执行名基名 | 「cpu / memory / processes:electron…」 | Electron 行退回 `percentCPUUsage`、服务名带上完整路径均红 |
| nettop 解析与差分、只算树成员、单次采样绝不带 `-L 0`、独立组 `pnet` 10 秒下限、非 macOS `unavailable`、失败是 error 不是 0、全新 pid 的一拍回 loading | 「network:electron：macOS 走 nettop…」「…非 macOS unavailable…」「内嵌 Python 助手：…」；`sysmon-client.test.cjs`「pnet 组…独立成组，10 秒一拍，不拖慢 net 组」 | 不过滤树、`-L 0`、拆平台门、去掉无基线守卫、失败改报 0、去掉表头校验、组改回 `net`、下限改 2 秒均红 |
| 磁盘 I/O：macOS 经内嵌 Python 助手逐 pid 差分、只问树成员、解释器起不来 / 没有 libproc 是 `no-helper`、结构体对不上是 `helper-mismatch`、崩溃与超时是 error、Linux `/proc/<pid>/io`、win32 unavailable | 「diskIo:electron：macOS 经内嵌 Python 助手…」；「内嵌 Python 助手：请求的 flavor 与声明结构体同为 v2 + 多个真实 pid 真跑 + 哨兵自检」 | 退出码 3 / 4 的分支逐个去掉或互换、助手失败改判 unavailable、pid 列表换成常量均红；版本改回 6、哨兵核对拆掉、哨兵没铺、大小核对改错、字段表少一个均红（真跑用例因此退出码非 0） |
| GPU 时间占比 = Δ树 ÷ Δ全部 × 设备利用率；上下文退出不整拍重置；计数倒退只跳过该 pid；设备空闲为 0；设备级取不到是 error；没有 GPU 上下文 / 非 macOS unavailable | 「gpu:electron：GPU 时间占比 = Δ树 ÷ Δ全部 × 设备利用率…」「…nettop / 助手 / ioreg 输出解析与逐 pid 计数差分」 | 直接取设备利用率、树不过滤、空闲改 loading、设备级失败改报 0、无上下文改报 0、创建者判定改错、去掉无基线守卫、拆平台门均红 |
| GPU 设备利用率同拍共享：`gpu:system` 与 `gpu:electron` 一拍只读一次 `IOAccelerator`、两个范围用同一个数；下一拍重新读（调度器给同一拍的采集器同一个 `ctx.tick`） | `sysmon-electron.test.cjs`「GPU 设备利用率同拍共享…」（两个命令出口装同一个替身，谁先调用都不碰真实 `ioreg`） | 应用范围退回自己再读一次、系统范围退回自己再读一次、共享不看拍号（永远沿用第一次）、调度器不传拍号、`ctx` 不带拍号均红（「永远沿用」另被既有的「设备级取不到是 error」用例独立击杀） |
| 渲染端：`procNetIntervalMs` 归一化（下限 10 秒、上限 60 秒、默认、非数值）、rc 块 `intervals.pnet` 跟随配置 | `overlay-resmon-registry.test.cjs`「归一化…」「zuRcRcBlock…」 | 写死 5000、钳位放宽、默认改 2000、rc 块写死均红 |
| 设置页第 9 个间隔行（10–60 秒）与读不到配置时的兜底默认值 | `overlay-resmon-settings.test.cjs`「resources 子 Tab 控件齐全：9 间隔…」「应用网络间隔：读不到配置时的兜底默认值也是 10 秒」 | 下限改 1、上限改 600、兜底默认删掉均红（兜底一项是变异跑出的真存活后补的用例） |
| 应用页：GPU 时间占比行、进程 I/O 物理读写标注、进程表首列「进程」与其余进程的可执行名、口径说明、页签「应用 / App」、范围名「ZCode 应用」、原因文案 | `overlay-resmon-tooltip.test.cjs`「应用 Tab = ZCode 进程树…」及既有文案断言；`overlay-resmon-store.test.cjs`「应用范围的 GPU 标题…」「磁盘 I/O 助手对不上系统接口时…」 | GPU 行删掉、进程名退回内部类型、物理读写标注删掉、页签改回 Electron、内存卡改回旧名、表头改回「类型」、标题里的占比去掉、范围守卫与 ok 守卫逐个去掉、原因文案改回均红 |

变异共 72 条不同的变异，全部击杀：59 条打这一批的首版（主进程 35 条打产物 `sysmon-client.cjs`，渲染端 24 条打各自分片），8 条打助手的修复，5 条打 GPU 设备利用率的同拍共享。过程里有 4 条不是一次击杀：T10（`ps` 成功但零行也标「进程树可用」）与 R07（设置页兜底默认值）是**真存活**——各补了一条用例后击杀；T36、T33 是清单原文缩进写错（`SPEC_ERROR`），修正后击杀。另有 1 条（GPU 占比的上限钳位）是等价变异——树内增量是全部增量的子集，占比在构造上不可能超过 100%——已从清单移除。清单与结果：`mutation-tree-spec.py`、`mutation-tree-1.json` … `mutation-tree-4.json`（与本说明同目录）。跑完产物与分片都逐字节还原。

全量回归：进程树首版（00:22）Node 3588 例（2 失败 / 3 跳过）、Python 1647 例（1 失败 = 零点时钟夹具，见下）；含助手修复的一版（01:03，`sysmon-client.cjs` `55b59cb146d4d98e`）Node 3590 例：3585 过 / 2 失败 / 3 跳过，Python 1647 例全过；含 GPU 同拍共享的最终版（01:15，`overlay.js` `ec8cdcd4bf867583`、`sysmon-client.cjs` `c2ade6589c13ba87`）**Node 3591 例：3586 过 / 2 失败 / 3 跳过；Python 1647 例：0 失败 / 15 跳过**。2 个失败与上一节相同（本机 Chrome 158 的环境红、活体用例在全量并发下的抖动——把基线 d2adf4a 导出到临时目录跑同一个文件，同样是 86 过 2 红、用例名一致；活体那例单跑连跑 4 次全过）。零点前后 `test_hosts_workbuddy` 的快照用例必红一次：夹具用 `now − 1 小时` 当「今天」的会话，00:00–01:00 落到昨天——把时钟拨快 65 分钟后 21 / 21 通过，01:03 那轮全量里也自己恢复了，不是回归。

合并件（运行目录实际部署的超集）另做两层校验：双向等价校验（去台账行后「超集 − 对方增量 = 工作树产物」「超集 − 本次增量 = 运行目录文件」）；符号链接影子根里对 54 个读产物的测试文件跑合并件——1084 例过 1081，3 条失败是超集固有的结构差异（两条锁 `VERSION = "v498"` 的契约，超集里是并行会话的 v499；一条比对插件副本）。夹具全量的结果见 `../app-scope-process-tree/README.md` §3（验收脚本更新前 44 / 4 / 2 / 1，更新后 45 / 4 / 2 / 0）。
## 审查合并阶段（2026-11-30，v500，变基到 fork/main 72c37a6 之后）

变基后的全量（垫片环境，`127.0.0.1:9229` 不通 → 活体用例跳过）：Node 3754 例（0 失败 / 5 跳过）、Python 1693 例（0 失败 / 16 跳过；该轮日志未入库，修复后的最终候选复跑一轮的日志已入库，见下一节）；语法 7 项、构建与副本一致性 6 项、油猴脚本构建 1 项全过。

`tests/test_plugin_runtime` 的「同源同步热更」用例在主干本身（72c37a6 干净检出）即红：夹具在没有窗口时先跑了一拍热更，主干规则 28 把无可见窗口的热更拍整体暂停，`zusage.py` 的 mtime 基线要到有窗口的那一拍才记，变化被判成「没变」。生产上常驻 Python 必须有窗口才启动，走不到这个状态；夹具改成先挂窗口再跑第一拍。

变异（私有执行器：只在一次性副本里施加，从源文件字节重新生成、跑完还原并校验哈希；清单 `mut_spec_r1fix.final.py`，结果 `mut-r1fix-final.json`）：**52 条全部击杀**——首轮审查漏网的 14 条（预算白名单 / 转发行上限 / 间隔全组钳制 / statfs 黑名单 / `rcClean` 数组上限 / `retryMs` 封顶 / macOS 内存钳制 / `warnMs` 上限 / 规范键优先 / Tooltip 主值转义 / 自有包装豁免 / 探针超时下限 / 总开关恒真）各补了用例，另 37 条打本轮修复本身（观测链与采集拍的隐藏门控、rAF 单链与句柄、`master()` 只读、状态型补丁四门、冲突撤净、刷新项登记、库路径来源与 env 语义、`lstart` 防护键、内存 partial、脱敏泛化、临时文件清理、三处句柄自删清单、标题语言、单拍抛错续拍）。

1 条判为**等价变异**移出清单：日志清理的根守卫去掉 `isSymbolicLink()` 判定——`lstat` 对符号链接恒返回「非目录」，去掉后仍走同一处早退（用例保留：根是符号链接时清理在列目录之前就整体跳过）。

两条变异第一次补的用例是假杀（用例在未变异代码上也红），已改成真杀并复核：安装门的「自有历史包装」要用沙箱自己的 `window` 引用（门内比较的是 `target === window`）；探针超时下限要断言拒绝原因是「参数非法」（下限放宽后会落到后面的「没有窗口句柄」，结果同样是 `ok:false`）。
## 最终候选审查（2026-11-30，四路）

四路只读审查（观测器与规则 21 / 补丁验证门与合并完整性 / 主进程侧 / 文档与隐私），每路另做 6 条变异（24/24 击杀），合并完整性用 `git apply -R --check` 对并行提交 `e9859c7` 的全补丁做反向存在性检查：20 个文件逐行在位，无丢失。首轮候选在干净检出上跑全套：Node 3754 / 0 红 / 5 跳，Python 1693 / 0 红 / 16 跳（该轮日志未入库）；下表修复之后的最终候选在干净检出上再跑一遍：**Node 3755 / 0 红 / 5 跳，Python 1693 / 0 红 / 16 跳**，日志 `check-all-20261130-final.log.gz`、`node-all-20261130-final.log.gz`、`python-all-20261130-final.log.gz`（同为垫片环境）。修复后的增量另经一路复审：无 BLOCKER / MAJOR，6 条变异全杀，五条修复逐条确认。提交历史随后整理过（脱敏并入特性提交、五条修复并入对应的修复提交），本节审查时的候选提交号不在仓库历史里，故不记。

发现与修复：

| 发现 | 严重度 | 修法 | 锁 |
|---|---|---|---|
| `hostDbFile` 只走四层宿主会话库镜像，绕过用户配置的 `hosts.zcode.db_path`——那一行 stat 的是默认库，大小报错 | MAJOR | 改传统计链的 `dbFile()`（覆盖优先，否则镜像） | `inject-sysmon`「the sampler receives the stats chain's own DB file」 |
| 脱敏新分支的起始边界不含全角标点：「存储（/Volumes/…）」漏替换 | MINOR | 边界补常见全角标点，路径本体遇到全角标点即止 | `inject-resmon`「redacts every absolute path form」 |
| Tooltip 的 1 秒年龄心跳没有隐藏门控：固定打开的详情卡在窗口隐藏后仍每秒重渲染 | MINOR | 隐藏期只续约不重渲染 | `overlay-resmon-tooltip`「年龄心跳按规则 21 门控」 |
| `visibilitychange` 丢失、采集拍兜底复活帧链后快照仍停在「已暂停」 | MINOR | 兜底分支接管可见转变 | `overlay-perf-observe`「规则 21：…事件丢失由采集拍兜底」 |
| `hidden` / `refocus` 未过宿主验证门时仍挂着可见性监听 | MINOR | 监听挂载条件收紧为过门 | `overlay-perf-patches`「宿主验证门覆盖非包装类补丁」 |
| 证据与过程文档含本机用户目录路径（文本 18 个文件 262 处 + 压缩日志 14 个文件 76 处） | BLOCKER（隐私） | 过程文档改 `~` 形式、证据记录改 `<home>` 占位、三个证据工具脚本改从 `RC_WT` 或 HOME 取工作树、压缩日志重压 | 推送前 `git grep` 复核为 0 |

变异：清单 `mut_spec_final.py`、结果 `mut-final.json`——**58 条全部击杀**（上一节的 52 条 + 本轮修复的 6 条：`dbFile` 接线、全角边界、只扩边界不让路径本体、年龄心跳门控、兜底接管可见转变、监听挂载条件）。
