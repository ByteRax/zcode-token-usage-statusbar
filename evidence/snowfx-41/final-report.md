# SnowFX 4.1 · final-report（SnowFX-4.1 无人值守工作包）

- 工作树：`.worktrees/snowfx-4.1`，分支 `goal/snowfx-4.1`，**已提交为单个提交（父＝origin/main=`fc11e57e`，VERSION v840→v841）**；PR #1005／#1007／#1008／#1011／#1012 之后，含 snowtale 1.2.7 与 FrostRink 1.0.1；期间共搬基线四次（da5d7d43→16afadb8→e604ac26→5b7baf97→fc11e57e，见 §8）。本机部署见 §9。
- 产出：`snowtale@1.3.0`（源码版本，未发布）＋`snowtale.schema@1.1.0`；fx／pixi 零改动。
- 证据根：本目录。入库内容：`patches/W2-W4-visual-physics-play-protocol.patch`（W1–W4 相对 `da5d7d43` 的累计补丁存档）、测试日志 `test-results/`、`deploy-hot.json`、真机结果 `real-machine/results/`（48 份 JSON／CSV）、关键截图 `real-machine/shots-selected/`（11 张）。全套 91 张截图与各次基线搬移的备份补丁（`WORKTREE-BACKUP-*.patch`、`FINAL-cumulative-*.patch`，均 >1 MB）只在本机工作树留存、未入库；下文 `shots/` 路径均指本机全套目录。
- 隔离实例：app 副本 `/private/tmp/zusage-iso-sfx41`、合成 HOME `/tmp/zhmeyQ`、CDP 9357（与用户真实 ZCode 9229、另一会话的 9355 实例全程隔离）；真实 `/Applications/ZCode.app` asar sha256 前缀 `4b52be4e589ffd7a` 前后一致。

## 1. 总判定（两轮之后）

| 维度 | 判定 | 依据 |
|---|---|---|
| 15 项功能覆盖 | **PARTIAL**（14 PASS／1 PARTIAL，无 BLOCKED；见 `feature-matrix.md`） | 每项有实现或有降级路径；未验子项逐条列在 §5 |
| 五个波次 | 完成 | W1（1、2、5、6）→W2（视觉雪体）→W3（3、4、12、14）→W4（7–10、schema）→W5（15、集成） |
| A 视觉 | **PASS（GPU 路径）／PARTIAL（Canvas2D 节能档）** | GPU：独立验收 17/18、主代理亲评 16/18，无 0 分；Canvas2D（eco 档）真机能跑、静态、零 ticker，但主代理亲看 `r6-eco-closeup.png`：仍见细线六角星、柔团偏少，质感明显弱于 GPU（主代理约 12–13/18） |
| 人工验收 | **未做** | 以上均为验收角色与主代理看图，最终需用户亲眼确认 |
| B 正确性 | PASS | 账本 60s 误差 ≤0.1%；几何迁移按质量；零宽／窄胶囊／面消失／dt=0／5s 用例全过；让位链在支撑不足的面不吞礼物 |
| C 性能 | **PASS** | 强制 GC 后 heap 差值 +0.03MB；CPU 增量 ≤0.2pp；帧节奏与旧版相同（p95 18.2ms、>33ms 帧 0） |
| D 生命周期 | PASS | 启停 30 次 `__raxThemeDiag` 头尾全等；30 分钟 heap/RSS 企稳、档位全程 0；更新只下变化对象、同 PID、回滚逆迁移成立 |
| E 交付 | PARTIAL | 见 §5 未验项 |

## 2. 性能对比（隔离实例 1440×900@2x，预热 30s＋采样 120s；`real-machine/results/performance.csv`）

| 版本 | p50 | p95 | p99 | >33ms | 渲染进程 CPU | heap（未强制 GC） | heap（强制 GC 后 ×3） |
|---|---|---|---|---|---|---|---|
| 主题关闭 | 16.7 | 18.2 | 18.6 | 0 | 5.2–5.5% | 77.6MB | — |
| 旧 1.2.5 | 16.7 | 18.2–18.3 | 18.6 | 0 | 11.8–12.4% | 64.8MB | 98.23MB |
| 新 1.3.5（第二轮）×3 | 16.7 | 18.2 | 18.6 | 0 | 11.6–12.4% | 98.2MB | — |
| 新 1.3.6（终版） | 16.7 | 18.2 | 18.6 | 0 | ≈同上 | — | 98.20MB（**+0.03MB**） |
| 新 eco | 16.7 | 18.2 | 18.6 | 0 | 4.9% | 104MB | — |

- 第一轮报的「heap +40–52MB」是口径假象：旧版 64.8MB 是长会话里一次偶然的全量 GC 后读数，新版读数里含多轮面板/设置操作的常驻 JS；两边都 `HeapProfiler.collectGarbage` 后差值为 0。
- 纹理：`__raxThemeDiag().textures` 50（旧）→ 94（第一轮）→ 35–44（第二轮）；TextureSource 50→4；mock 每帧场景耗时 −22%。
- GPU 计数器：**未验**（`EXT_disjoint_timer_query` 在 ANGLE Metal 上为模拟实现）。基线本身 p95 即 18.2ms（宿主自身节奏）。
- 包体积：snowtale raw 616,283→713,751B（+15.8%）、br 126,196→145,656B（+15.4%）；主插件常驻四桶基线 149,770B（已超 137,000 上限，非本轮），本轮 +≈4.8KB。

## 3. 对抗审查与修复

三轮独立审查（A 包内、B Core 协议、C 第二轮变更），确认缺陷 18 项全部修复并补回归：
- **P0**：`bake()` 返回裸 `CanvasSource`——真实 pixi 上 GPU 路径第 2 帧起永久回退 Canvas2D（单测桩看不出，真机才发现）。
- **P1**：渲染快照不刷新密度／压实、风声未接线、脚印无渲染；Core 成功／提交边沿在默认配置下发不出、失败边沿重绑时重播历史。
- **P2**：庆祝礼物 x/y 写反、菜单冷却秒当毫秒；第二轮的让位链在「地面够宽但可用支撑不足火堆」的面里会无限吞自动礼物（18000 步吞 17 件，修后礼物均值 0.16→2.2）。
- **P3**：音频 `Math.random`、流星尘埃种子逐帧重掷、换代 seq 不重置、试用 schema 回退、mount 前事件静默吸收等。
- 变异：A 3 处杀死 2（41 内部上传失守无测试可抓——静态零上传由 42 的场景级门把守）；B 3/3；C 3/3（35% 预算、惰性 Texture 归零、instanced 探针）。

## 4. 最终门禁（基线 fc11e57e）

收口链两轮候选：首轮 `372e7b49`（4 路独立审查：无 BLOCKER／MAJOR；修复 8 处 MINOR 后 amend）→ 终轮候选 `29b61cf3`＋本报告的文档修订（2 路复审：无 BLOCKER／MAJOR）。下列数字在 `29b61cf3` 上重跑过。

`node --test`（theme-*／overlay-theme-*／frostrink／ignore-reduced-motion／overlay-bridge／overlay-chat-error-retry）→ 主题相关 879 条 **878 过**；唯一一条红是 main 自己 FrostRink 的 `prefers-reduced-motion`（`src/theme-pack/frostrink/05a-host-gate.js:26`，`fc11e57e` 上即红，非本轮引入）；`check_overlay_version.py` 通过（v840→v841）；`python3 -B scripts/check_all.py --quick` PASS；`python3 -B -m unittest tests.test_theme_pkg tests.test_plugin_package` OK（146）；`theme_pkg.py check` 五节 OK；`sync_plugin.py --check` 一致。

## 5. 未验项与已知缺口（不得视为通过）

1. **视觉剩余差距**：角色脚下无独立接触阴影（A 唯一扣分项）；少量小晶体仍可辨。
2. 篝火：落位／点击／重生单测＋真机均 PASS（三轮视口切换恒 ≥1、窄屏路灯让位、真实点击三连击）。
3. Canvas2D 真机（eco 档）：功能 PASS（`tickers=0／textures=0／canvases=1`，切回自适应恢复 pixi-webgl2），**视觉未达 GPU 水平**——试过再压暗冰晶，会打破既有 `sparkle flakes draw six arms` 契约断言，按「不改既有测试」撤回；120Hz／144Hz 未验（CDP 无刷新率模拟）；rAF-hog 降档未逼出；音效听感未验；GPU 计数器未验。
4. `inputPulse` 的 Core 产源未接（无免读文本的安全信号，DECISIONS 禁止新增宿主 DOM 观测——按裁决降级为只做发送反馈）；`retry` 产源已接在插件自己的自动重试模块里（单测钉住「发送成功恰一次 retry 事件」），真机未验（假模型造不出 1302 限流）；风险反馈（升级一刻冷色微光）已实现并有单测，真机造不出真实 warn/critical、未实拍。
5. 新装饰无独立开关（schema 只加两个键）：冰棱＝accumulation＋dockSnow、路灯＝trees、篝火＝sleigh、fox/rabbit＝任一伙伴计数>0；访客限地面活动；「随深浅主题选预设」只做推荐高亮；侧区窄于 32px（灯）／40px（火）时按契约不落位。
6. 已知两后端形态差异：Canvas2D 的大颗冰晶在虚焦带里仍画晶体（GPU 画虚焦盘），计数口径一致；改动会破坏既有 `sparkle flakes draw six arms` 契约断言，故保留。
7. 旧 Core＋新包：31 键过不了新包精确校验→包 fault→显示默认主题（不半激活）；实际被依赖闭包校验前置拦截。
8. 测试覆盖缺口：41 内部上传失守无测试可抓。
9. 「点菜单外收起」已补做（临时监听、收起即拆、不 preventDefault），真机 PASS。

## 6. 真机复验轮次

- **首轮 T1–T10**（`results/install-base.json`、`perf-base.json`、`t3-*.json`、`matrix-t4.jsonl`、`perf-new*.json`、`static-zero-upload.json`、`hot-toggle-30.json`、`soak-30min.json`、`sb-quality-*.json`、`t10*.json`）：T1–T8、T10 PASS，T9 PARTIAL。
- **1.3.3／1.3.4 终验**（`final-*.json`、`last-*.json`）：GPU 路径、AI 事件（success 恰 1 次、无重播、env 40/40 带 ai）、Esc 收起 PASS。
- **第二轮 r2（1.3.5）**：A 17/18；CPU 增量 ≤0.2pp；篝火重生 PASS。
- **终轮 r3（1.3.6）**（`r3-gc-*.json`、`r3-dark-1440.png`、`r3-snow-closeup.png`）：强制 GC 后 heap +0.03MB；A 复评 17/18。
- **补做 r6（1.3.10）**（`r6-update-1310.json`、`r6-eco-backend.json`、`r6-final.json`、`shots/r6-eco-*.png`）：点外收起 PASS、Esc PASS；eco 档 Canvas2D 真机 PASS（功能）／视觉弱于 GPU；retry 事件真机未验。
- **收尾 r4／r5**（`r4-campfire.json`、`r5-campfire.json`、`shots/r5-cf-{lit,unlit}.png`）：篝火真实点击 **false→true→（伙伴入座 8s 后）false→true**，PASS。r4 发现「点不灭」的根因是按下链里篝火命中排在伙伴抓取之后（已修，`tests/theme-snowfx-41-input-audio.test.cjs` 链序回归）。

## 7. 回滚

见 `rollback.md`（本轮已提交为分支 `goal/snowfx-4.1` 上的单个提交，父＝`fc11e57e`；未合并前弃分支即可，合并后 `git revert`）。

## 8. 基线搬移记录（一次操作失误与恢复）

把全是未提交改动的 worktree 从 `da5d7d43` 挪到 `16afadb8` 时，`git stash push -u` 因 30MB 未跟踪证据目录失败，但命令链没有停下，`git reset --hard` 清掉了工作树改动，随后 `stash pop` 弹出的是仓库里**别的会话留下的旧 stash**并带冲突落入。事前落盘的 `git diff`（`patches/WORKTREE-BACKUP-pre-rebase.patch`）完整保留全部改动；清回干净基线后 `git apply --3way` 回贴，仅生成物 `ui-lab.html` 冲突（重新生成）。别人的 stash 因冲突被保留、未被消费；用户主工作树与运行目录全程未动。教训已入记忆：stash 列表跨会话共享、失败必须中断、搬基线用补丁三方合并。


## 9. 本机部署（2026-12-21 13:38，用户指示「部署到本机」）

走 `scripts/deploy_hot.py` 正门，证据 `deploy-hot.json`；部署前基线：真实宿主 `__zusageGen=7`、主题 snowtale ready。

| 文件 | 运行目录（`~/.zcode/zcode-token-usage-statusbar`） | 插件缓存副本（`…/1.5.36`） | 生效状态 |
|---|---|---|---|
| `overlay.js` | 已部署（备份 `.pre-snowfx41-20261221-133826-overlay.js`） | 已同步 | **热重载已验证**：同一页面 `__zusageGen` 7→8，主题实例重挂 ready、无 fault |
| `domain-theme.cjs` | 已部署（备份 `.pre-snowfx41-…-domain-theme.cjs`） | 已同步 | **热换已验证**：主题域第 2 代、同 PID 99347、`ACTIVE`、旧资源全 0（`deploy-hot.json`） |
| `theme-contract.cjs`、`theme-store.cjs` | 已落盘（`install_file`，各留 `.pre-snowfx41-*`） | 已同步 | **冷文件待完全重启** |
| 主题包 snowtale@1.3.0 | **未安装** | — | 不经手工塞清单：会污染序号账本（下次正式发布被判回放）与留下 `version_conflict`；正道是发布 |
| `turn-stats.js`、`zusage.py`、`usage_stats.py`、`quota-client.cjs`、`domain-performance.cjs` | 受保护，未动（均非本轮改动） | — | — |

`deploy_hot.py --audit` 闭包自检通过。部署面说明：本轮新增了主题域的能力探测（旧 contract／store 在时迁移不跑），所以域可以先于冷文件热换而不出错；迁移能力在完全重启后才生效。重启后旧版 snowtale（现装 1.2.3）照常运行，行为不变。
