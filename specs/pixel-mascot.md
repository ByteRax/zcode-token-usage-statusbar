# 像素伙伴（Pixel Mascot）

## 1. 功能定位

在 ZCode 输入卡片顶缘渲染可交互的像素伙伴，支持 **单宠自由开关（Claude 蟹 / Gemini 猫 / GPT 白龙 / DeepSeek 蓝鲸 / 迷你小蟹角）** 与 **双宠经典 / 四宠同台 / 四宠+三蟹 / 全员休息** 快捷预设（**默认关闭 / 全员休息**）：
- **Claude 蟹**（`clawd`）、**Gemini 猫**（`cat`）、**GPT 白龙**（`dragon`）、**DeepSeek 蓝鲸**（`whale`）：16×10 统一 Canvas 像素渲染；
- **迷你小蟹角**（`cowboy` 牛仔 / `shades` 墨镜 / `wizard` 巫师）：3 只小巧像素蟹在走廊巡逻、碰钳、翻越与互动。

## 2. 默认状态与设置入口

- **持久化键**：
  - `localStorage["zusage3.mascotMode"]`：宠物配置模式，闭集 `"duo" | "quad" | "quad_crabs" | "custom" | "off"`，缺省 `"off"`（默认关闭）。
  - `localStorage["zusage3.mascotRoster"]`：5 项单宠开关 JSON（`{c,k,d,w,m}`），缺省全 `0`（全员休息）。
  - `localStorage["zusage3.mascotEnabled"]`：兼容开关，缺省 `"0"`（关闭），仅显式开启或任一宠物启用时为 `"1"`。
  - `localStorage["zusage3.mascotHabitat"]`：昼夜像素摆件开关，缺省为开启（`1`），显式 `"0"` 关闭。
- **设置入口**：⚙ 设置面板左侧导航独立分区「像素伙伴 / Pixel mascot」（`data-sec="mascot"`）：
  - 五张花名册卡（`.zu-mascot-card[data-roster=c|k|d|w|m]`，Claude 蟹 / Gemini 猫 / GPT 白龙 / DeepSeek 蓝鲸 / 迷你小蟹角）：点击切换单宠上场（`aria-pressed="true"`、显示「上场中」）与休息，圆点色固定；
  - 四个预设按钮（`.zu-mascot-preset-btn[data-mpreset=duo|quad|quad_crabs|off]`）：双宠经典 / 四宠同台 / 四宠+三蟹 / 全员休息，一键写入花名册；面板按当前花名册反向派生高亮的预设（自由组合即「自定义」语义，无按钮高亮）；
  - 「全状态实时预览」卡片：内置可交互预览舞台（`.zu-mascot-preview-stage`）及全套姿态预览按钮，覆盖日常发呆与彩蛋（`idle`、`idle-look`、`idle-wave`、`idle-laptop`、`walk`）、认真营业（`thinking`、`typing`、`building`、`compacting`、`music`、`conducting`）、心情与睡眠（`happy`、`notification`、`error`、`sleeping`、`waking`）及玩家互动与物理（`poke-left`、`poke-right`、`tickle`、`drag`、`squash`）。
- **远控与特殊窗格隔离**：`mobileMode`（移动远控页）不挂载；每张主/常规输入卡片至多挂载一组舞台，随卡片创建/销毁幂等对齐。

## 3. 渲染、动画与交互设计

- **挂载锚点与全高度拖拽 / 5 层叠叠乐**：
  - 锚定在输入卡片容器（`.chat-composer-input-surface` 或 `[data-composer-layout]`）顶部边缘（`position: absolute; bottom: 100%; left: 14px; right: 14px`），`pointer-events: none` 舞台容器 + `pointer-events: auto` 角色节点，确保不阻挡输入和滚动；
  - 舞台根 `.zu-mascot-stage` 显式标注 `-webkit-app-region: no-drag`；
  - 向上拖拽可达输入卡顶部至窗口顶缘（`minY = -(sr.bottom - 56)`），松手后检测下方是否有同水平范围伙伴：若目标塔高 `< 5` 层，则稳稳叠到目标头顶组成高塔（最多 **5 层**），下方伙伴被拖走时上方顺滑落回地面并触发挤压回弹（`squash`）。
- **小紫猫彩虹极光（Chroma）与 11 款昼夜像素摆件**：
  - **彩虹极光**：当舞台叠成 **≥ 3 层高塔**、4 连击挠痒痒小紫猫或预览「彩虹极光」态时，Gemini 猫（小紫猫）披上流动彩虹极光色；
  - **11 款昼夜像素摆件**：在舞台右侧自动按当前时段呈现 11 款昼夜像素摆件之一（`lamp` 台灯、`lantern` 灯笼、`candle` 蜡烛、`campfire` 篝火、`crystal` 水晶、`starjar` 星光罐、`cactus` 仙人掌、`hourglass` 沙漏、`coffee` 咖啡、`books` 书堆、`vinyl` 黑胶唱片），支持单击摆件循环切换款式。
- **Clawd 19 套双层精灵图与全互动状态机**：
  - **双层精灵（Canvas 实现）**：每角色为统一像素画布（`.zu-mascot-canvas`），主体色层与描边层在同一栅格内分道绘制，随暗色/亮色主题换色；未使用 PNG/mask 资产；
  - **互动方式**：
    - **轻戳小钳子**：单击左半边或右半边身体分别触发 `poke-left` / `poke-right`；
    - **疯狂挠痒痒**：`450ms` 内快速连点 4 下触发 `tickle` 爆笑踢腿；
    - **拎起来晃一晃**：按住拖拽进入 `drag` 悬空模式，松手落地回弹；
    - **挂机小憩与唤醒**：对话安静超过 `60s` 进入 `sleeping`（冒 `Zzz`），打字/发消息/点击立刻触发 `waking` 伸懒腰；
    - **日常发呆与随机彩蛋**：空闲每 `4.2~9s`（迷你蟹 `1.2~3.2s`）随机触发 `idle-look`、`idle-wave`、`idle-laptop` 或水平漫步巡逻；
    - **AI 会话联动**：运行中依次体现 `thinking` / `typing` / `building` / `compacting`（偶发 `music` / `conducting`），完成切换 `happy`（5.2s），出错切换 `error`（持续到下一次统计更新推翻状态）。
  - **礼貌满分（自动避让）**：当输入卡上方出现 `/` 命令菜单、@ 提及弹窗（`[role="listbox"]`、`[role="option"]`、`[data-testid="slash-command-menu"]`）、排队消息或问答确认卡片（`[data-testid="interaction-takeover-card"]`、`[data-testid="side-question-panel"]`）时，舞台自动平滑隐去避让，不遮挡按钮或菜单。
- **性能与 UI 一致性约束**：
  - `05-pixel-mascot.js` 顶层零副作用，随 `spawnInstance` 末尾 `zuMascotBoot()` 启动，`disposeOverlay` 中调用 `zuMascotDispose()` 彻底回收；
  - 帧循环仅使用单一 `setTimeout` 自续约（`100ms`），**不使用 `setInterval(`**；`document.hidden` 时立即停拍，切回可见后自然恢复；
  - 全部 CSS 与颜色遵循 `00-ui-a` 设计 Token，通过 `scripts/check_ui_consistency.py --check`。

## 4. 验收场景

1. 默认配置下 `state.mascotEnabled === 0`、`state.mascotMode === "off"`，主界面不挂载 `.zu-mascot-stage` 与定时器。
2. 启用「四宠+三蟹」预设后，舞台渲染 7 只伙伴（4 主宠 + 3 迷你小蟹角）；切换 `duo`（2 只）、`quad`（4 只）、`off`（0 只）及单宠开关后立即生效。
3. 19 套双层精灵图索引完整；单击左右触发 `poke-left` / `poke-right`，450ms 内 4 连击触发 `tickle`，拖拽可达框顶并回弹。
4. 关闭总开关或调用 `zuMascotDispose()` 后，所有 `.zu-mascot-stage` 节点、样式表、事件监听与定时器全部清零。**预览舞台是样式表的借用方**：在「像素伙伴」分区里点「全员休息」时面板的预览仍在展示样例花名册（`zuMascotPopulatePreview` 对空花名册回退 `quad_crabs`），09 分片的点击处理器会在 `zuMascotSyncEnabled()` 之后重新 `zuMascotMountPreview` 并把样式表挂回；因此 `zuMascotStopPreview`（面板关闭 / 切离分区）是预览生命周期的终点，功能已关闭时必须在此归还样式表——否则「全员休息」后关面板会残留一张 `style.zu-mascot-style`（Windows 真机 ZCode 4.1.2 v530 实证）。 建舞台或首帧抛错时同样归还：`zuMascotMountPreview` 只归还本次借来的样式表（进入前样式表不在才移除，活着的舞台自己挂过样式时不碰），清理已建 actor 的 window 指针监听与节点，异常原样上抛（调用方的错误处理不变）。
5. `python3 sync_plugin.py`、`python3 scripts/check_ui_consistency.py --check` 及 `tests/overlay-pixel-mascot.test.cjs` 全部通过。
