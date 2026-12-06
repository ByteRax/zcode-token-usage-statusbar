# specs/pc4-architecture.md — Pixel Companion 4.0 架构与协议（PC4 Beta）

状态：已实现（PC4 Beta Rebuild，2026-12-06 切换）。取代 specs/smart-pet-behavior.md 的架构篇与 smart-pet-config.md 的存储/IPC 篇；素材库/安装链仍见 specs/pet-library.md。

## 1. 分层与单一权威

```
宿主信号（渲染端 turn-stats/store / 主进程 windowActivity / DB pet-events）
  → 事件归一（05-pet-companion-runtime + 08-instance-bridge 馈入钩子）
  → 纯核心决策（05-pet-companion-core：正交状态 + 候选排期 + 优先级仲裁；零 DOM 零定时器，时间/随机全注入）
  → 应用级授予（src/pet/10-companion-coordinator：grant/ack 租约、冷却、DND 夜段、goal 终态复核）
  → 表现（05-pet-companion-stage：语料填充 + 单舞台气泡；05-pixel-mascot：舞台/动画/物理）
  → 配置唯一权威（src/pet/09-companion-store：companion-config-v2.json，CAS/原子写/0600/一次性迁移）
```

- **相位真值在渲染端**（turn-stats/store 订阅是唯一实时源），**终态真值在主进程 DB**（session_target：complete→verified、budget_limited→paused；渲染端声称的 verified 不作数）。渲染端相位事件只作排期输入，绝不伪造终态。
- **用户文本永不过 IPC/日志**：`privacy.localTaskText===true` 时渲染端就地分类（05-pet-semantics 纯函数），仅 `{topicId?, memeId?, messageId}` 进 grant 元数据；consent=false 时桥连行文本都不读。
- **零新增每宠定时器**：核心排期全部 deadline 存表、挂 mascot 既有总拍（runtime.start({pump}) 注册，08 桥组装时同时驱动 presentation.pump）；主进程唯一允许定时器=天气自动刷新 deadline（12-env-service）。

## 2. V2 配置（唯一权威）

- 文件 `<宠物根>/companion-config-v2.json`（09-companion-store）：schema/defaults 严格校验（08-companion-config 内联语义：全层 additionalProperties:false、跨字段 fixed 模式身份、DND 起止不同、危险键拒绝、pets≤512）、CAS（expectedRevision 不符回 `{ok:false,error:"revision_conflict",doc}`）、锁+同目录 tmp+rename 原子替换、0600 恒定、损坏备份 `.corrupt-<ts>-<pid>`（同内容只备一次）、未知 schemaVersion fail-closed。
- patch 只走叶子白名单 `PC4_PATCH_PATHS`（08 分片）；`environment.weather.city` 由天气服务经 store 特权写 `pc4SetWeatherCity` 落盘（坐标只在主进程；`pc4SanitizeForRenderer` 保证渲染端 view 永无 latitude/longitude）。
- 一次性 V1 迁移：marker `.pc4-migrated.json` 幂等（源 sha256 前 16 位；失败记 reason）；映射 whisper.customMin/off、physics.preset/slingshot/collide、pets.persona→personaText、sleepSetId(crouch/prone)→sleepPose、chat/balance 同名；天气城市/授权、任务文本、通知、AI 自动参数、运行态一律重置。V1 原文件不改写，备份一次 `.pre-pc4-migration-<ts>`。

## 3. 协议与 IPC（V2 唯一）

- 分发：渲染端 `zuPetClient` V2 包装器 → `pluginRequest` → inject-main → 06-service 前缀直路由 → `pc4Handle`。action 名单（冻结）：`pet-lib-pc4-{get,patch,sleep,grant,ack,event,state,weather-get,weather-search,weather-select,weather-refresh,weather-cancel,chat-history,chat-send,chat-cancel,chat-delete,chat-models}`。
- 传输门：所有 pc4 请求必须带 `protocol:2`（缺失 → `{ok:false,error:"protocol_mismatch",restartRequired:true}`，D17 不半兼容）；协调器转发天气/聊天给后置子服务（`pc4WeatherService`/`pc4ChatService`，Promise 式 `handle(剥前缀 action, req, wc)`）前剥除 protocol（子服务键白名单不含它）。子服务缺席 → `{ok:false,error:"unavailable"}`。
- grant 链：渲染端 `speak-request` → `pc4-grant`（应用级单权威：同时刻至多 1 有效 grant；租约 2000ms；kind 冷却 work 15s/idle 180s/care 900s/meme 30s + 应用级 globalAutoGap 8s，全部从 displayed ack 起算；DND 夜段 [23:00,06:00)、lateNight 显式例外每夜 key 一次、pause 优先）→ `grant.granted{grantId,candidateId,expiresAt}` → 气泡展示 → `pc4-ack(grantId, displayed|dropped)`（幂等）。丢 ack/拒绝/过期 → 保守锁 2000ms+该类最短冷却，不重试旧事件。
- 单例/热换：`appSessionId` 挂 `globalThis.__zuPc4AppSessionId` 跨热换保留；协调器/商店簿记 dispose 全清。

## 4. 构建与分发

- 渲染端分片字典序依赖：`companion-core < companion-runtime < companion-stage < corpus-data < dialogue < semantics < env-core < env-fx < env-ui`；主进程 `08-companion-config < 09-companion-store < 10-companion-coordinator < 11-notify < 12-env < 13-chat < 14/15-anim < 16-corpus-data`。
- 分片计数（切换后）：overlay 82、pet 17（tests/test_plugin_package.py 硬钉）。
- 生成物：`overlay.js` / `pet-library.cjs`（build_overlay.py / build_pet.py 拼接）+ 插件镜像（sync_plugin.py）；语料唯一源 `docs/pc4/corpus.json` → `scripts/build_corpus.py --check` 生成双端数据片（05-pet-corpus-data.js / src/pet/16-corpus-data.cjs），逐字节防漂移。
- 部署纪律：pet-library.cjs 属热换模块；inject-main.cjs 属冷文件（需完全重启）。**首次 V2 启动会触发一次性迁移与重置**，更新说明必须写明「Beta 设置已重置；城市与权限需重新设置；聊天历史重启后清空」。
