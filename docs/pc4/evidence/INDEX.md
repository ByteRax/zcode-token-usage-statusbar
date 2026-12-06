# PC4 Beta 实景验收证据（screenshots-r8）

合并后 main（0c0a6cf6→v652）隔离实例实景走查截图，深浅成对（宿主 localStorage zcode-theme 切换，真实主题 token 非模拟）。

## 三主线活证
| 截图 | 证明 |
|---|---|
| grant-bubble-light/dark | 「说句话」→ zu-pc4-bubble 语料台词（grant 键门 meta/事件/presNum 三修复活证） |
| chat-send-modelunavailable-dark | follow 模式如实「模型不可用——不自动换模型」（T094） |
| chat-local-reply(-2)-light/dark | 本地模式语料回复+本地台词徽标（T091） |
| menu-light | D5 右键菜单 12 项全活（G3 接线） |
| weather-candidates(-2)-dark | 真实 open-meteo 地理编码消歧「武汉 · 湖北 · 中国」（T101） |
| weather-selected2-dark | 天气就绪：17.1°C/体感 16.9°C/湿度 84%（T102，真实 forecast） |
| weather-revoked-dark | 「天气授权已撤销：缓存已清、自动刷新已停」+ consent 复位（T107） |
| env-state-dark | 未授权默认态完整 UI（T099 拒绝搜索的前置态） |

## 四区 × 深浅（hub-*.png 8 张）
伙伴/陪伴/环境/实验室四区，每张前置可见性锚点断言（面板 open + 锚点 elementFromPoint 命中）后出图。

## 其余
chat-open/chat-dots/chat-menu-open：聊天窗结构与 ⋯ 菜单；companion-local/companion-area-light：陪伴区本地切换；center-dark：设置中心。

## 索引者注意
- 「过期时长断言容 runner 时差」等测试侧修复见同仓 tests/ 对应提交
- 完整验收叙事：R9-acceptance-report.md（pc4-goal-work/，未入库副本）与 R1–R8 报告链（pc4-review-work/）
