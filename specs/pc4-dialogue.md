# specs/pc4-dialogue.md — 统一语料、人格、话题、梗与聊天（PC4 Beta）

状态：已实现。语料唯一源 docs/pc4/corpus.json（608 条，独立复核 R1 通过+58 处修复）；选择器 05-pet-dialogue、语义 05-pet-semantics、数据片 scripts/build_corpus.py 生成双端。取代 specs/smart-pet-behavior.md 台词篇与 05-pet-chat-core 内嵌词库（X07）。

## 1. 语料与质量门

- 608 条独立语义双语台词（同一 ID 中英成对，译文不另计），配额：work 120（7 子类各 ≥10）/ topic 90（12 主题各 ≥5）/ daily 90 / meme 65（13 梗各 ≥5）/ care 45（4 类各 ≥8）/ weather 45（7 类各 ≥5）/ dream 40 / greeting 35 / manual 35 / chat 35。
- 红线（build_corpus.py 构建期 + validateCorpus 运行期双门）：NFKC+casefold+去空白标点后 zh/en 各自全库零精确重复；近重复（zh 3-gram / en 词 4-gram Jaccard>0.6）告警人工复核；长度极限 zh≤60 汉字、en≤160 字符；weight 1..5；id 全局唯一 `<category>.<subtype>.<NNN>`。
- `--check` 逐字节校验生成物；坏语料整构建失败。

## 2. 选择器（05-pet-dialogue）

pick(entries, {category, subtype?, persona, lang("zh"|"en"), topic?, excludeRecent?}, {rng, recentMax=20, relax})：场景/语言/人格硬过滤 → 排除最近 20 个实际展示 ID（应用级环，stage 在 displayed 时推入）→ 小类别不足放宽到同 category 兼容通用池（topics 含 general 或同 topic）→ 仍不足放宽历史（不破坏场景过滤）→ 种子加权抽样。全链 fail-closed：缺 rng/无合格语料 → null（宁可不说）。无固定 lineSalt（X04 废除）。语料缺失/纯垃圾 → runtime/表现层按 dropped 结案。

## 3. 人格与话题/梗

- 六人格 default/worker/tech/gentle/playful/calm 只影响表达（personas 过滤 + 语气），不暗改冷却/频率；每宠 personaPreset+自由 AI 人设（≤2000 码点，仅显式 AI 聊天使用）。
- 12 主题（code/debug/test/review/deploy/git/design/research/data/write/planning/general）：consent 门内对当前用户提交行就地分类（NFKC+casefold+英文词边界+中文长词优先；否定/引号/代码块过滤；弱信号 general；事件去重 sessionId/messageId）；保留 topicId/置信度桶，正文永不出渲染端。
- 13 梗（kyun/omg/doge/sike/worship/peace/doubt/wakuwaku/smilepain/ojisan/deploy/meeting/review）：registry alias 表驱动；同消息至多 1 梗（显式>长词>priority）；deploy/meeting/review 仅显式口语触发；梗冷却 30s 从实际展示计；表现=素材映射 → fallbackPose → 静态（不空帧），工作时只头顶道具。

## 4. 聊天（13-chat-service + 05-pet-chat-core/ui）

- 双路径：本地聊天恒可用（唯一语料 chat 类 + 轻量意图表 + 人格过滤 + 展示环 + 固定种子抽样；零模型零预算零网络）；AI 聊天仅用户显式发送且模型过白名单（chatModelCandidates；缺 model-puller → `unavailable` 如实回报，不隐式换模型/fallback）。
- 预算：每日 0–500（默认 20），AI 手动请求发起即计一次，取消/失败不退；预检白名单失败不烧预算。
- 历史：内存态、按 petKey 隔离、≤20 轮、只存 {role,text}；V1 遗留历史文件只读播种一次（损坏/超限按空、绝不改写）；显式删除清内存并移除遗留文件。**重启/热换后聊天历史清空**（Beta 裁决：用户文本不落盘；升级说明告知）。
- 生命周期：取消（AbortSignal/代际）/切窗/卸载丢弃迟到回包；错误回执 10 码如实（invalid/busy/model_unavailable/budget_exhausted/cancelled/timeout/network/unauthorized/unsafe_reply/unavailable/io_error）；回复净化与危险拒绝沿用安全骨架。
- 任何自动行为零 chatComplete 可达（tests/pet-companion-chat-service.test.cjs 静态守卫 + pet3-loop 降级用例锁定）。
