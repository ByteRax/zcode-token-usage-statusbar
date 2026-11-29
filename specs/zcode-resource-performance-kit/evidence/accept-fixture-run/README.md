# 夹具级全量验收（2026-11-29 14:59，被测浮层 `aa711d61`）

> 这是下午真机最终一轮验收所用的那一版构建。傍晚又改了顶栏、设置、补页观测、Tooltip、报告五个分片，产出最终构建 `6389b4c2`，对它重跑的夹具全量在 `../accept-fixture-run-6389b4c2/`（含 `-r2` 第二次）。本目录保留作过程记录。

**这是夹具证据，不是真机证据。** 同一个真机验收脚本 `scripts/resmon_live_accept.cjs`（断言、截图、恢复流程不改），把 CDP 端口指向无头 Chrome：

- 页面：`tests/speed-tooltip-host/host.html`（QA composer 复刻）+ 注入的 48px 标题栏壳，结构对照真实宿主 `header > div(行) > div(标题) + div(右侧操作组)`；**行首带 232px 左侧区域**（对照 ZCode 4.0.0 真机：会话标题簇从 x=237 开始）。不带这段区域时，顶栏把会话标题挤成 0px 的缺陷在夹具里测不出来。
- `overlay.js`：工作树原文（3170177 字节，sha256 前 16 位 `aa711d613385f734`，与当时运行目录里的一致）。
- V2 帧：`scripts/resmon_fixture_feed.cjs` 每 5 秒推一帧，数据来自真机 store 的一次只读导出（`live-samples.json`，33 键），叠加小幅抖动——**数值有真实来源，但不是实时采样**。
- 夹具里走真实 Escape 键、经开发旁路装补丁（`--allow-esc --allow-patches`）——这两项真机上不做。
- 不碰用户的 ZCode 窗口、运行目录与配置。

复跑：

```bash
scripts/resmon_fixture_accept.sh /tmp/rc-guard/live-samples.json --out specs/zcode-resource-performance-kit/evidence/accept-fixture-run
scripts/resmon_fixture_accept.sh <live-samples.json> --only S06-scope-menu,S08-overflow   # 只跑部分场景
```

`live-samples.json` 的来源：对真机 `window.__zusageSysmon` 的 store 做一次只读导出（键 → 样本）；`scripts/resmon_fixture_shots.py --samples` 用的是同一份。

## 结果

| 状态 | 条数 | 说明 |
|---|---|---|
| PASS | 47 | 含收尾的 `RESTORE`（配置逐字节恢复）与 `S11-hide`（360px fail-closed 隐藏） |
| BLOCKED | 1 | `S11-icon`：行宽 345 − 左侧区域 232 − 原生按钮 56 − 边距 28 = 29px，连图标入口都放不下（designs/11 的 360px 图标入口在带左侧区域的标题栏布局上不可达） |
| NOT_RUN | 3 | 见下 |
| FAIL | 0 | |

控制台错误 0 条，用时 268.6 秒。明细见 `summary.json`（每条带几何或原因字段）与 `results.md`，区域截图在 `shots/`（113 张）。这轮跑在截图边距收紧之前（断言完全相同），夹具页只有 QA 文本，边距不涉及隐私。

关键实测值：1024px → 顶栏 470px、极简 + 折叠 4 项，标题簇保有 203px；800px → 顶栏 180px、折叠 9 项，标题簇 269px；390px 极窄 Tooltip 经旧位置 chip 锚点：宽 374、x=8、无横向溢出、3 张统计卡；S27–S31 真实点击的行为证据（上下移、改间隔、观测开关、补丁开关翻转）；`T-esc` 真实 Escape 关闭 Tooltip 通过；浅色主题两项通过（夹具页自带 `__zuSetTheme`）。

### NOT_RUN 的 3 条（夹具原理上覆盖不了，只能真机验）

| id | 原因 |
|---|---|
| `S40-remote` | 夹具没有远端分栏 |
| `S14-stale` | 模拟主进程一直在推帧，重订后不会出现过期态（真机上抓到了重订后第一拍） |
| `S15-unavailable` | 需要 Electron 主进程的能力表（真机 30 项） |

### 夹具没有覆盖的（即便 PASS 也不等于真机通过）

真实标题栏里的像素级几何、真实 rAF / LoAF 归因、远端整窗、多窗口、宿主 React 重挂、全部 `resmon-*` 主进程动作、真实的 fs / 验证门路径。真机结果见 `../accept/README.md`（主窗口）与 `../accept-isolated/README.md`（隔离第二实例）。

## 当天验收（夹具 + 真机 + 隔离实例）发现并修掉的问题

脚本自身（都会造成假通过或假失败，已修）：S03 图例断言结构写反；S16 Tab 循环表达式多一个引号；S17–S22 被 NOT_RUN 占位重复；S11 在无入口时也判 PASS；S06 偶发失败（改配置后 250ms 内的节流重建落在按下 / 松开之间，点击被吞——现在等重建落地）；浅色两场景恒 MANUAL（改用夹具页的主题切换器）；**在会话生成中发 Escape 会被宿主当作停止当前运行**（现在真机不发任何按键）；量错了标题元素（量的是 28px 的路径图标按钮，不是标题簇）；注入假帧验证危险态被实时流覆盖（改用真实采样 + 临时阈值）；CDP 断连后无恢复（现在重连并重试 restore）；场景超时后不取消（现在吊销令牌）；1024 / 800px 顶栏缺失仍判 PASS；S27–S31 只做存在性断言（现在真实点击）；S08 宽窗下没有折叠项（现在模拟 1024px）。

产品缺陷（见验收报告 §4.3）：顶栏可用宽度把自己也算进去；图标入口一级沿用 200px 标题预留导致 360px 整体隐藏（现按标题下限 48px 另算）；Tooltip 外宽 452（改 border-box）；**顶栏可用宽度没扣标题栏行首 232px 的左侧区域**（窄窗下把会话标题挤成 0）。
