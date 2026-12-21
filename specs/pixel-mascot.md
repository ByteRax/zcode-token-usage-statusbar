# 像素伙伴（Pixel Mascot）

## 0. 相关规格

智能伙伴 PC4（Pixel Companion 4.0：行为状态机与 grant 排期、四区设置与右键菜单及键盘 T/S、手动睡姿、额度情绪、本地/AI 聊天、天气与系统通知）的契约在 [pc4-behavior.md](pc4-behavior.md) 与 [pc4-ui.md](pc4-ui.md)（架构/语料/天气分册见 [pc4-architecture.md](pc4-architecture.md)、[pc4-dialogue.md](pc4-dialogue.md)、[pc4-weather.md](pc4-weather.md)，素材库/安装链见 [pet-library.md](pet-library.md)）；长期约束与陷阱见 [.zcode/rules/smart-pet.md](../docs/rules/smart-pet.md)（含物理 rAF 环判据）。本文只保留原生像素伙伴的既有契约，被 PC4 改写的部分（睡眠权威移交 `ZU_PC4_RUNTIME`、拖拽弹簧与弹弓、四区设置 hub）以上述规格为准。

## 1. 功能定位

在 ZCode 输入卡片顶缘渲染可交互的像素伙伴，支持 **单宠自由开关（GLM 小智 / Claude 蟹 / Gemini 猫 / GPT 白龙 / DeepSeek 蓝鲸 / 迷你小蟹角）** 与 **双宠经典 / 四宠同台 / 四宠+三蟹 / 五宠+三蟹 / 全员休息** 快捷预设（新用户默认仅开启 GLM 小智）：
- **Claude 蟹**（`clawd`）、**Gemini 猫**（`cat`）、**GPT 白龙**（`dragon`）、**DeepSeek 蓝鲸**（`whale`）：16×10 统一 Canvas 像素渲染；
- **迷你小蟹角**（`cowboy` 牛仔 / `shades` 墨镜 / `wizard` 巫师）：3 只小巧像素蟹在走廊巡逻、碰钳、翻越与互动。

## 2. 默认状态与设置入口

- **持久化键**：
  - `localStorage["zusage3.mascotMode"]`：宠物配置模式，闭集 `"duo" | "quad" | "quad_crabs" | "five_crabs" | "custom" | "off"`，缺省 `"custom"`。
  - `localStorage["zusage3.mascotRoster"]`：6 项单宠开关 JSON（`{g,c,k,d,w,m}`），缺省仅 `g` 为 `1`；已有配置保持原样。
  - `localStorage["zusage3.mascotEnabled"]`：兼容开关，缺省 `"1"`（开启小智），仅显式开启或任一宠物启用时为 `"1"`。
  - `localStorage["zusage3.mascotHabitat"]`：昼夜像素摆件开关，缺省为开启（`1`），显式 `"0"` 关闭。
- **设置入口**：⚙ 设置面板左侧导航独立分区「像素伙伴 / Pixel mascot」（`data-sec="mascot"`）：
  - 六张花名册卡（`.zu-mascot-card[data-roster=g|c|k|d|w|m]`，Claude 蟹 / Gemini 猫 / GPT 白龙 / DeepSeek 蓝鲸 / 迷你小蟹角）：点击切换单宠上场（`aria-pressed="true"`、显示「上场中」）与休息，圆点色固定；
  - 五个预设按钮（`.zu-mascot-preset-btn[data-mpreset=duo|quad|quad_crabs|five_crabs|off]`）：双宠经典 / 四宠同台 / 四宠+三蟹 / 五宠+三蟹 / 全员休息，一键写入花名册；面板按当前花名册反向派生高亮的预设（自由组合即「自定义」语义，无按钮高亮）；
  - 「全状态实时预览」卡片：内置可交互预览舞台（`.zu-mascot-preview-stage`）及全套姿态预览按钮，覆盖日常发呆与彩蛋（`idle`、`idle-look`、`idle-wave`、`idle-laptop`、`walk`）、认真营业（`thinking`、`typing`、`building`、`compacting`、`music`、`conducting`）、心情与睡眠（`happy`、`notification`、`error`、`sleeping`、`waking`）及玩家互动与物理（`poke-left`、`poke-right`、`tickle`、`drag`、`squash`）。
- **远控与特殊窗格隔离**：`mobileMode`（移动远控页）不挂载；每张主/常规输入卡片至多挂载一组舞台，随卡片创建/销毁幂等对齐。

## 3. 渲染、动画与交互设计

- **挂载锚点与全高度拖拽 / 5 层叠叠乐**：
  - 舞台几何上锚定在输入卡片容器（`.chat-composer-input-surface` 或 `[data-composer-layout]`）顶部边缘（左右内缩 14px、高 56px、底边贴输入面顶），`pointer-events: none` 舞台容器 + `pointer-events: auto` 角色节点，确保不阻挡输入和滚动。**v850 起舞台节点挂在 `body` 下**（`.zu-mascot-stage.zu-mascot-lift`，`position: fixed; z-index: 31`），由 `zuMascotSyncLift` 每个总拍按宿主客户矩形镜像上述几何——停靠舞台原是输入面的子节点，困在 composer 外壳 z-10/z-20 的层叠上下文里，永远低于主题图层 `.zu-theme-layer`（z-index:30），雪檐会盖住站在状态行上沿的伙伴；自由停放舞台同为 31。宿主断连／被 inert 工作区覆盖／零客户矩形／祖先 `visibility:hidden`·`opacity:0`／礼貌隐藏时整台 `display:none`（不再靠「舞台是宿主后代」随宿主隐）；
  - 舞台根 `.zu-mascot-stage` 显式标注 `-webkit-app-region: no-drag`；
  - **问询面板让位（v566）**：问询/权限确认面板卡（`[data-elicitation-dialog-card]`，v408 锚点）弹出在输入卡上方时，舞台在舞台几何缓存失效后（ResizeObserver 触发或 1s 兜底对账，见「调度预算与几何缓存」）跳到面板顶上方 4px（`rec.lift` 记账、groundY 与既有队列/胶囊让位同一套；非升层舞台写内联 `bottom: calc(100% + lift)`，升层舞台由 `zuMascotSyncLift` 折算成 `top` 上移，12 号域快速让位钩子写的内联 `margin-bottom` 同样折算为上移量），宠物站在问题上沿、不遮挡提问文字；面板消失回落。多分栏取与输入卡水平重叠的最低可见卡；水平不重叠的面板不影响舞台。面板顶逼近窗口顶（<56px，与队列让位同阈值）时经 `zuMascotCheckPolite` 置 `data-polite="hide"` 隐藏舞台；
  - 向上拖拽可达输入卡顶部至窗口顶缘（`minY = -(sr.bottom - 56)`），松手后检测下方是否有同水平范围伙伴：若目标塔高 `< 5` 层，则稳稳叠到目标头顶组成高塔（最多 **5 层**），下方伙伴被拖走时上方顺滑落回地面并触发挤压回弹（`squash`）。
- **小紫猫彩虹极光（Chroma）与 11 款昼夜像素摆件**：
  - **彩虹极光**：当舞台叠成 **≥ 3 层高塔**、4 连击挠痒痒小紫猫或预览「彩虹极光」态时，Gemini 猫（小紫猫）披上流动彩虹极光色；
  - **11 款昼夜像素摆件**：在舞台右侧自动按当前时段呈现 11 款昼夜像素摆件之一（`lamp` 台灯、`lantern` 灯笼、`candle` 蜡烛、`campfire` 篝火、`crystal` 水晶、`starjar` 星光罐、`cactus` 仙人掌、`hourglass` 沙漏、`coffee` 咖啡、`books` 书堆、`vinyl` 黑胶唱片），支持单击摆件循环切换款式；
  - **摆件拖拽与位置记忆**：摆件 wrap 统一 pointer 事件，按 5px 位移阈值区分单击（循环切换款式）与拖拽（`setPointerCapture` 跟手、transform translate 实时跟随）；松手后与宠物同款落地——落地/同步 y 取摆件地面公式 `lift − queueLift`（无 lift 为 0）：胶囊/队列抬高舞台时贴回输入卡顶缘，与区间外宠物同一条地平线（摆件 transform x 以右端为基准恒负，对 `zuMascotGroundY` 的 dock 区间判定恒等于区间外，故用独立公式避免首轮 targetLeft 未就绪时被错误覆盖为 0——v571 切会话悬空回归的根因），220ms cubic-bezier 平滑下落观感（与宠物 EndDrag 落地同一参数），兜底定时器摘除 transition 恢复跟手；pointerup / pointercancel / window blur 全部经统一出口收口（仿 zuMascotEndDrag）——截图/通知/切窗抢走指针（pointerup 不到达）时同样落地不留悬空；舞台高度变化时经 `rec.habSyncGround`（AdjustStage 数据就绪后调用）同步落位；落点偏移存像素伙伴 state 的 `habDragX`/`habDragY`，经 00 分片 persist 落 localStorage `zusage3.mascotHabDrag`（JSON `{x,y}`，开机回读做有限数校验，恢复后由地面公式对齐——旧版悬空值一并拉回），重注入与重启后还原位置；摆件 wrap `bottom` 固定 `0`，不溢出舞台底缘；
  - **拖拽区域约束**：拖拽过程中从摆件舞台向上 `closest` 查找宿主 `contenteditable`/`textarea`/文本输入框，包围盒相交时沿穿透最短轴把摆件推出输入区——摆件落点自由，但不遮挡打字区域；拖拽与恢复偏移均钳制在视口内（4px 边距），防止拖出窗口丢失——恢复时越界的既有偏移会被拉回并回写 state。
- **Clawd 19 套双层精灵图与全互动状态机**：
  - **双层精灵（Canvas 实现）**：每角色为统一像素画布（`.zu-mascot-canvas`），主体色层与描边层在同一栅格内分道绘制，随暗色/亮色主题换色；未使用 PNG/mask 资产；
  - **互动方式**：
    - **轻戳小钳子**：单击左半边或右半边身体分别触发 `poke-left` / `poke-right`；
    - **疯狂挠痒痒**：`450ms` 内快速连点 4 下触发 `tickle` 爆笑踢腿；
    - **拎起来晃一晃**：按住拖拽进入 `drag` 悬空模式，松手落地回弹；
    - **挂机小憩与唤醒**：对话安静超过 `60s` 进入 `sleeping`（冒 `Zzz`），打字/发消息/点击立刻触发 `waking` 伸懒腰；
    - **日常发呆与随机彩蛋**：空闲每 `4.2~9s`（迷你蟹 `1.2~3.2s`）随机触发 `idle-look`、`idle-wave`、`idle-laptop` 或水平漫步巡逻；
    - **AI 会话联动**：每张输入卡的实时统计驱动思考、打字、工具执行和压缩四种工作动作。挂载对账与设置变更只确保舞台存在。会话成功完成后庆祝一次（5.2s），中断后回到待机，失败时显示报错动作。点戳、拖拽和斜杠道具可打断工作动作，结束后恢复。（全局规则，站长 2026-12-18 裁定：所有动画忽略系统「减少动态效果」，工作状态照常播放动画。）
    - **长思考活动**：连续思考约 7 秒后开始，随后约每 8 秒活动一次，各角色错开。自由站立的伙伴先环顾，再交替走出一小段后返回（最多 28px）或原地跳起（12px）并回弹。走动留在当前落地区域，避开相邻伙伴。空间不足、手动摆放以及叠塔顶层仅原地跳；支撑其他伙伴的角色原地挥手。动作沿用现有物理帧，任务换阶段、弹窗避让和减少动态效果时收回动作，抓取时从当前显示位置接手。
    - **后台 Agent 活动**：后台 Agent 运行时，宿主将其显示为工具执行。持续执行约 7 秒后，宠物也会间隔走动或跳跃，动作间保持建设姿态；普通长时间工具执行同样适用。停止执行或切换阶段时结束当前活动，恢复对应状态。
  - **礼貌满分（自动避让）**：当输入卡上方出现 `/` 命令菜单、@ 提及弹窗（`[role="listbox"]`、`[role="option"]`、`[data-testid="slash-command-menu"]`）或问答确认卡片（`[data-testid="interaction-takeover-card"]`、`[data-testid="side-question-panel"]`）时，舞台自动平滑隐去避让，不遮挡按钮或菜单。
- **性能与 UI 一致性约束**：
  - `05-pixel-mascot.js` 顶层零副作用，随 `spawnInstance` 末尾 `zuMascotBoot()` 启动，`disposeOverlay` 中调用 `zuMascotDispose()` 彻底回收；
  - 帧循环仅使用单一 `setTimeout` 自续约（基拍 `100ms`，v587 起全体舞台几何隐藏且无预览时降为 `1000ms` 并按拍补齐 `zuMascotTickIdx`），**不使用 `setInterval(`**；`document.hidden` 时立即停拍，切回可见后自然恢复；
  - 全部 CSS 与颜色遵循 `00-ui-a` 设计 Token，通过 `scripts/check_ui_consistency.py --check`。

## 调度预算与几何缓存（v587）

舞台调度把每帧成本花在「确实有可见变化」的时刻。观感红线是**动画帧推进的时序不变**：原生宠精灵图逐拍换帧（主宠尾/耳 `tickIdx%4`、迷你蟹 `tickIdx%2`、呼吸每 6 拍、摆件火光 `tickIdx%6`），因此**可见舞台保持 100ms 基拍整帧渲染，不跳拍**；降频空间在不产生可见变化的舞台（几何隐藏/菜单隐藏）与不产生位移的物理帧。

### 物理 rAF 环（zuMascotPhysTick / zuMascotArmPhys）

- `zuMascotStepPhysics` 的 `keep` 返回语义：任一演员处于 `thinkingMove` 进行中、`floorJump` 未落地或 `flying`（抛掷/互跳空中，含重力积分）即 `true`；全部落定返回 `false`，rAF 环随之停摆并归零 `zuMascotPhysLastTs`。
- 拉环门：`zuMascotArmPhys` 仅当 `zuMascotPhysPending()`（任一 composer/自由/预览演员 `flying || floorJump || thinkingMove`）才注册 rAF；全体静止时拉环是空操作，不允许「先拉起再空步进一帧再停」的空转环。**PC4 物理接线合入后（判据细则见 [.zcode/rules/smart-pet.md](../docs/rules/smart-pet.md) §4）判据是并集**：另计入 `dragging && springMode`（弹簧拖拽）、`squashAt`（挤压）与残余速度 `|vx|+|vy| > 0.05`——只认原有三种运动态会把弹簧拖拽 / 挤压 / 惯性滑行挡在环外，一帧都不走（`tests/overlay-mascot-tick-budget.test.cjs`「Pet 3.0 运动态也过静止门」）。步进预算对 Pet 3.0 物理同样生效（拖拽中豁免，弹簧跟随仍是每帧）。
- 步进预算：运动中至多 30 步/秒（间隔 <33ms 的 rAF 帧跳过步进、只续约下一帧）；任一演员拖拽中豁免、保持每帧。物理按 dt 缩放（封顶 40ms），跳帧不改变 `floorJump`（墙面时钟）与抛掷落地的时刻；`floorJump`/`thinkingMove` 的进度读 `Date.now()`，与步进频率无关。
- 重新拉起点：状态相位变化（`zuMascotStartThinkingMove`）、受外力（松手抛掷、迷你蟹互跳、跨区 `zuMascotStartFloorJump`）、窗口切回可见（`zuMascotOnVisible` 对 pending 运动补拉）。
- 物理环内的舞台宽度读 `rec.geo.stageW` 缓存（由几何重读与 ResizeObserver contentRect 维护），不再每帧 `clientWidth` 强制布局；缓存缺失时回退现读。

### 舞台几何缓存（zuMascotAdjustStage / zuMascotFreeBounds）

- 每舞台一份 `rec.geo`（`dirty`/`hr`/`hrAt`/`scopeEl`/`stageW`/`ro`），由 `zuMascotGeoAttach` 惰性创建：可用时单个 `ResizeObserver` 观察舞台、宿主与 composer scope（队列/状态行的出现消失改变 scope 高度，从而触发 RO）；回调只置 `dirty` 并提前唤醒节拍（`zuMascotNudgeTick`），绝不在回调里读布局。ResizeObserver 不可用时退化为纯 1s 兜底。
- `zuMascotAdjustStage` 重读触发：`geo.dirty`、或距上次重读 ≥`ZU_MASCOT_GEO_RECHECK_MS`（1000ms）兜底对账；拖拽/飞行中维持原 lift 提前返回（不变）。原 250ms 节流撤除。
- `zuMascotFreeBounds` 的宿主矩形 `hr` 按 `rec.geo` 缓存：`dirty` 或 ≥1s 兜底时重读；拖拽 onMove 与初始布局/缩放重钳位消费缓存，不再每次 pointermove 强制布局。
- 归属与回收：`rec.geo.ro` 随舞台生命周期在 `zuMascotRecGeoDispose` 断开——Tick 的失连清扫、`zuMascotDisposeCore`、`zuMascotFreeRemove`、`zuMascotStopPreview` 四处出口都调用。

### 外层节拍降频（zuMascotTick）

- 可见舞台：每拍整帧渲染（含 `zuMascotCheckPolite`），动画帧推进不变。
- 几何隐藏舞台（`rec.liftHidden` 且 `data-polite="hide"`）：静默——整帧渲染仅在 `geo.dirty` 或距上次整帧 ≥1s 时执行；RO 失效即下一拍恢复整帧。
- 菜单/问答卡隐藏舞台（`data-polite="hide"` 且非 liftHidden）：每拍只跑廉价 `zuMascotCheckPolite`（无强制布局；仅贴顶问询卡在 DOM 时读矩形，保证菜单关闭 ≤1 拍恢复），≥1s 兜底整帧。
- 全体舞台都处于几何隐藏且无预览/自由舞台时，外层 tick 降为 1000ms，并以 `zuMascotTickDebt` 把跳过的拍数一次性补进 `zuMascotTickIdx`（mod30/呼吸/摆件相位与墙面时钟对齐）；长拍在途时 `zuMascotNudgeTick` 清债提前唤醒；长拍在途时页面转为隐藏则欠账一并作废（隐藏早退同时清 `zuMascotQuietNext` 与 `zuMascotTickDebt`，恢复可见由 OnVisible 从基拍重新调度，首拍不得一次 +10 跳相位）。

### 诊断与验收

- `window.__zusageDiag.pet`（zuPetDiagState）口径不变：`ticks`/`draws`/`lastTickAt` 仍归 sprite 动画器原地更新，本节不新增字段、不替换对象引用。
- 验收（tests/overlay-mascot-tick-budget.test.cjs）：
  1. 全体演员静止：拉环被拒，连续 120 帧物理步进 0 次、rAF 环不驻留；
  2. 运动中：物理步进 ≤30 次/秒；拖拽中不受限；同一时间线上 `floorJump`/`thinkingMove` 的落定时刻与位置和步进频率无关；
  3. 相位变化/受外力/切回可见：物理环下一帧重新拉起；
  4. 舞台尺寸变化（RO 触发）：下一拍重读几何并重新钳位；静止舞台几何读取 ≤1 次/秒；
  5. dispose/换代：RO 全部断开、无残留 rAF/定时器，重新 Boot 可用。

## 4. 验收场景

1. 无既有偏好时仅开启 GLM 小智；既有阵容与全员休息设置不变。
2. 启用「四宠+三蟹」预设后，舞台渲染 7 只伙伴（4 主宠 + 3 迷你小蟹角）；切换 `duo`（2 只）、`quad`（4 只）、`off`（0 只）及单宠开关后立即生效。
3. 19 套双层精灵图索引完整；单击左右触发 `poke-left` / `poke-right`，450ms 内 4 连击触发 `tickle`，拖拽可达框顶并回弹。
4. 关闭总开关或调用 `zuMascotDispose()` 后，所有 `.zu-mascot-stage` 节点、样式表、事件监听与定时器全部清零。**预览舞台是样式表的借用方**：在「像素伙伴」分区里点「全员休息」时面板的预览仍在展示样例花名册（`zuMascotPopulatePreview` 对空花名册回退 `quad_crabs`），09 分片的点击处理器会在 `zuMascotSyncEnabled()` 之后重新 `zuMascotMountPreview` 并把样式表挂回；因此 `zuMascotStopPreview`（面板关闭 / 切离分区）是预览生命周期的终点，功能已关闭时必须在此归还样式表——否则「全员休息」后关面板会残留一张 `style.zu-mascot-style`（Windows 真机 ZCode 4.1.2 v530 实证）。 建舞台或首帧抛错时同样归还：`zuMascotMountPreview` 只归还本次借来的样式表（进入前样式表不在才移除，活着的舞台自己挂过样式时不碰），清理已建 actor 的 window 指针监听与节点，异常原样上抛（调用方的错误处理不变）。
5. `python3 sync_plugin.py`、`python3 scripts/check_ui_consistency.py --check` 及 `tests/overlay-pixel-mascot.test.cjs` 全部通过。
6. 持续思考超过 60 秒并反复对账输入框时，仍会触发走动或小跳并回到原位置。按钮两侧和按钮上方分别检查落地边界。叠放时只有塔顶跳起，塔的结构与手动摆放的落点保持稳定。切换工作阶段时停止活动。真实成功只庆祝一次。（全局规则：减少动态效果被忽略，活动不因它停止。）

## GLM 小智

- 新增蓝紫色像素灵狐「GLM 小智」，以独立花名册键 `g` 控制，新用户默认开启；旧配置缺少该键时保持关闭。
- 设置面板可单独开关，原有预设保持原阵容并关闭小智；新增「五宠+三蟹」开启全部角色。跨窗口同步和重启恢复保留开关。
- 小智使用独立造型与配色，接入现有全部姿态、点击、四连击、拖拽、叠塔、睡眠、会话状态和预览机制。

- 动作验收：截图中的通用预览均须有可见表现；小智的思考、笔记本/打字、建设、整理、听歌、指挥、庆祝和挠痒分别有可辨认的动作或道具，帧内道具不得被画布裁掉。连续戳的生气状态在预览中也优先显示。
- 彩虹极光是 Gemini 猫专属；白龙喷火由白龙展示，小智在此预览中作受惊反应；激光红点由所有主宠追逐。

- 小智专属「代码星光」：450ms 内连点小智 4 次时，在小智周围显示闪动的蓝紫代码括号，持续 12 秒；设置中可通过独立按钮预览。效果只作用于小智，并与挠痒等动作叠加。
- 预览按钮标明「GLM 小智专属」「Gemini 猫专属」「GPT 白龙专属」，说明各自触发条件；其他角色不会出现小智的代码星光。

## 设置快捷入口与互动指南

- 右键输入卡片上的任一宠物，阻止宿主右键菜单，并打开该输入卡所属状态条实例的「像素伙伴」设置；面板已打开时切换分区，不关闭面板。预览区宠物已在设置内，右键不重复打开。事件与角色一起销毁。
- 像素伙伴设置的标题行右侧提供「怎么和宠物互动？」按钮，窄窗口时可换行，按界面语言在默认浏览器打开 GitHub 主分支对应 README 的互动章节；宿主外链桥不可用时使用现有浏览器兜底。

## 状态按钮避让

- 输入框上方出现排队消息时，以当前输入框的可见排队区域顶缘作为左右两侧的地面；状态按钮存在时，中间区域继续落在按钮上缘。队列增删、隐藏或高度变化后重新测量并调整落点，不能遮挡队列内容及操作按钮。
- 当前输入框的 `composer-status-row` 显示状态按钮时，横向与可见按钮组重叠的宠物落到按钮上缘上方，左右空白处的宠物落到输入卡顶缘。判断时计入宠物宽度，避免停在边界时盖住按钮。默认停靠点仍在按钮组上方，可在整条输入卡宽度内拖放。
- 松手、抛掷落地及自动走动都按所在位置选择落地高度。叠塔沿用底层宠物所在区域的高度。拖拽或抛掷期间保持当前舞台坐标基准，结束后重新对账，不移动手动摆放的横向位置。
- 宠物自动走到两种高度的交界时，上台先跃起再越过按钮边缘，下台先跳离按钮再下落。落地有短暂回弹，随后继续走动。跳跃中可直接抓住宠物。（全局规则：减少动态效果被忽略，跨区跳跃照常播放。）
- 按钮隐藏、换行、移除或窗口几何变化后，在舞台几何缓存失效（ResizeObserver 触发或 1s 兜底对账，见「调度预算与几何缓存」）时重新测量当前输入框。上方空间不足时沿用隐藏策略，菜单和问答卡避让仍优先。预览舞台仍使用原有单一地面。药丸状态条按最后一个宿主子元素识别附件错误，跳过宠物舞台。

## 第三方宠物与新增交互

库存储、IPC 协议、配置 schema 与能力门的权威契约见 [pet-library](pet-library.md)；本章只写 `05-pixel-mascot.js` 的接线语义，以上各章既有契约全部保持不变。以下条款仅涉及 sprite 宠（`{kind:"sprite", key, pkg, format}` 条目）；原生六宠行为逐字不变。

### 阵容、master 与上限

- `zuMascotActiveList()` = 原生六键阵容（键名、顺序、预设语义不变）+ 已启用第三方宠物（按 `enabledCustomIds` 顺序追加在原阵容之后），对跨窗/异步合流后的总可见数设兜底上限 16（超出时截断尾部第三方宠物，不丢原生）。`zuMascotMode()` 返回字符串不变：含第三方即 `"custom"`，关闭即 `"off"`，否则为原阵容 join。
- master = 原生阵容任一在场 || 第三方任一启用，全仓唯一派生入口 `zuMascotMasterOf()`；00 启动初值只看原生阵容，宠物配置到达与跨窗 `storage` 同步均由此重算 `state.mascotEnabled` 并持久化。「全员休息」预设在第三方清空 CAS 在途时不提前置 0，回执后重算。zuPetClient 分片缺席、未探测或旧冷主进程一律按「无第三方」降级。
- 第三方宠物空闲自主巡逻（v557，用户指定）：会话空闲（animator base 为 idle、无环视注视、未拖拽、非 polite 隐藏；reduced-motion 已被全局规则忽略）时，随机间歇（约 5–12s）后沿输入框舞台地面走动 1.4–4s（图集 1/2 行跑动帧，随机方向，到舞台边折返），走完回待机；会话相位（thinking/typing/tool → running、等待 → waiting、失败 → failed）、拖拽、悬停挥手任意存在即让位；仅输入框舞台——自由停放位与「全状态实时预览」不巡逻。
- 可见 actor 上限 16（v557 起，原 8）：`zuMascotCapCheck(delta)` 按原生 g/c/k/d/w 各 1、m 计 3 个 mini 变体，加已启用第三方数及可选增量 `delta`（默认 0，第三方新增前传 `+1`）；设置页预设切换同样预检，超限拒绝并恢复原阵容、给双语提示，不静默让其它宠物休息。
- 预览舞台展示原生阵容 + 已启用第三方宠物（v557 起；空花名册回退 `quad_crabs` 语义不变）：第三方以 sprite 条目追加在原生之后，复用正式舞台的素材接线（`zuMascotAttachSprite`）与逐帧渲染，姿态按钮按映射驱动（`thinking`/`typing`/`building`/`compacting`/`error`/`idle-laptop` → 对应会话状态，其余姿态对第三方呈现待机）；会话驱动的逐窗格任务姿态不属于预览（预览无会话身份）。

### actor 接线（sprite）

- 素材经 `zuPetClient.loadAsset(key, sha256, done)` → Blob → `zuPetCreateSpriteAdapter`；解码缓存 `petKey:sha256` 共享、引用计数。`scalePercent/radius/lookEnabled/hoverEnabled` 变化走舞台重建（`stageKey` 指纹），缓存命中零重解码。加载失败或 `onError(bad_atlas/bad_image)` 时移除该 actor 并提示，不留黑框。
- 画布尺寸 = geo 宽高，脚底锚点对地面线（el 命中盒只到锚点，画布向脚底以下透明格溢出，不遮挡输入）；地面与叠塔只认锚点与不透明包围盒，不用整格。每拍 `frameAt`，帧或位置变化才重绘；拖拽/悬停/环视经 `dragStart/dragMove/dragEnd/hover` 进 animator，12px 方向磁滞与停 250ms 定格由 animator 承担。舞台 hidden（polite=hide、按钮区顶空不足）与减少动态实时映射 `setHidden/setReduced`。
- `zuMascotNotify(composer, phase, meta)`：第三可选参 `{sid, turnId}`，`turnKey = sid + ":" + turnId`，缺 `turnId` 视为 null。成功庆祝须由同会话非错误、非成功的活跃前置态跃迁而来（同会话 `success(T1)→success(T2)` 在 `composer` 与 `free` 两模式下均不误庆）并按 turnKey 幂等（账本有界 32，原生与 sprite 共用）：重挂/重绑不补庆祝且新 adapter 继承已完成轮账本，缺 turnId 的成功对 sprite 不庆祝（原生保持既有过渡语义）；`turn-stats.js` 在 `runningTool` 上透出 `status`，`completedInterrupted`、`pendingApproval` 两个宿主串原样透传给 sprite adapter（animator 内映射 abort/waiting）；同一 turn 的 thinking↔typing↔building 不重启 running。拖拽中的成功由 animator 待松手且同轮有效才播。自由停放多分栏共用舞台时按 `sid` 隔离状态（`rec.bySid` 上限 32，超出淘汰最旧），共享舞台只投射锚定会话（`zuMascotFreeHost` 对应 sid）的姿态，次要分栏回报仅更新自身 `bySid[sid]`，不覆盖活跃态或打断庆祝。
- 悬停（el 级 pointerenter/leave，300ms dwell、4s 冷却、点击/拖拽前清、`hoverEnabled=false` 或窗口失焦时不喂 inside）、环视（`setEl + zuPetLookSubscribe`，`zuMascotTick` 拍末 `zuPetLookSyncArm()`，几何变化处 `zuPetLookInvalidateRect`，失焦时 `lookEligible`/`zuPetLookProcess` 拒绝新输入、恢复焦点即恢复）只作用于 sprite 宠。`document.hidden` 时停拍前对全部 sprite adapter 调 `setHidden(true)` 并对账摘除环视监听；`window.blur` 同步清除悬停与环视。
- 拖拽统一出口 `zuMascotEndDrag`：pointerup、pointercancel、lostpointercapture、window blur、页面 hidden、dispose、舞台销毁全部经此结束拖拽、重置 `dragLastCX/dragLastCY` 并释放 pointer capture；取消不抛掷、不庆祝且自由停放取消时不调 `zuMascotFreeSave` 落盘，落点安全着陆。窗口级 blur / reduced-motion 变化监听只在存在 sprite actor 期间挂载，清零即摘。

### 自由停放

- `placement:"free"` 对全部启用键统一生效：每个可见主窗口每键一个 actor，挂在窗口级舞台（`.zu-mascot-free`，fixed 全窗、不拦截指针、层级低于下拉/弹层）；composer 输入卡舞台保持空壳，切回 `composer` 即恢复。预览与移动远控页不挂。`zuMascotNotify` 在 `composer` 分支同步记录 `zuMascotFreeHost`；`zuMascotFreeEnsure` 复用舞台且 `zuMascotFreeHost` 变化时更新 `rec.host` 并对非拖拽 actor 重跑落点避让；`zuMascotFreeTick` 在 `resized` 判断前同步 `rec.host`；`zuMascotArm()` 将 `zuMascotFreeRec` 纳入工作条件，确保自由模式下主节拍正常武装；`zuMascotDisposeCore` 经 `zuMascotFreeRemove()` 逐 actor 清理。
- 不做叠塔与抛掷物理：位置只在窗口安全边界内（顶部 48px 标题栏拖拽区之下、活动输入矩形之外——初始布局、窗口缩放与拖拽共用同一输入矩形避让纯函数；菜单与问答卡沿用 `data-polite` 舞台级避让）。位置以归一化 `{nx,ny}` 表示；sprite 键在正常拖拽结束（未取消）时经 `zuPetClient.setConfig({freePositions})` 落盘（每次拖拽至多一次写），原生键的停放位置仅会话内有效（配置键集只收库键）。窗口缩放/分屏变化按归一化位置重新钳位。提供全局 `zuMascotFreeReset()`：调用后下一拍把自由停放舞台全部 actor（含原生与第三方）重铺回默认位置（第三方按配置 `freePositions` 取不到则用默认槽位）；配置推送中 `freePositions` 键数由 `>0` 变为 `0` 时亦自动重铺。

### 生命周期与性能

- 配置订阅按能力门懒启动：仅当 `window.__zusagePluginState.petLibrary === true` 且 zuPetClient 可用且非 `mobileMode` 才挂 `window.__zusagePetLib`（打本代 `_zuGen = MY_GEN` 标记）、`probe()`（幂等）并订阅；推送（ready/config/view）触发 master 重算 + 按需重建。master 关闭的关闭分支保留订阅（否则无法被「重新启用」推送唤醒）；代际 `disposeOverlay` 关闭弹框、调 `zuPetClient.dispose()`，且仅当 `window.__zusagePetLib._zuGen === MY_GEN` 时删除，避免旧代晚于新代销毁时误删新代入口。移动远控页一律不做。
- 诊断：`window.__zusageDiag.pet.actorCount` 归本分片维护（原地更新）。未启用第三方宠物时零新增 window/document 监听、零定时器、零 rAF、零绘制；环视监听由共享追踪器保证至多 1 个。

