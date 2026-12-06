# 沉淀模板、分层落点示例与增量状态约定
遵循目标项目的标点、术语与排版风格，不机械填空。

## 1. 分层落点速查（以本仓库及 ZCode 规范为准）
写入前先定位唯一主落点，优先在既有文件的对应主题节内合并或追加，不新建重复文件。

- 红线：宿主引擎只加载向上找到的第一个 AGENTS.md（上限 100KB），绝不在子目录新建，否则子目录会话遮蔽根文件。

## 2. `docs/rules/*.md` 可执行规则条目写法
规则条目＝结论+触发范围+根因锚点+边界与验证；禁止入库：空洞口号、易变计数，以及把 `.zcode/` 下尚未合入或已改方案的草案当成现行规则。

## 3. `docs/` 专题经验或排障条目写法
docs 条目＝适用范围+现象与触发条件+根因与源码依据（仓库相对路径）+现行方案与被弃方案对比+验证方法；没有证据的字段直接省略，不编造行号或未执行的实机测试结果。

## 4. 可选本地增量状态（默认不创建，按需存 `.zcode/`）
分批断点状态文件缺失、损坏或版本不匹配时，回退为对现行规则与根 `AGENTS.md` 重新语义比对，不得以状态文件不可读为由重写既有规则。

- 默认与现行文本做语义比对，不创建额外索引文件；不得在 docs/ 下创建 docs/experience-index.json 污染受控文档目录。
- 仅当用户要求对大批历史记忆分批断点扫描，才在被 .gitignore 默认忽略的 .zcode/memory-distill-state.json 记录脱敏摘要。
- 状态文件 JSON schema：schemaVersion=1；entries[] 每项含 id、sourceRefs、sourceDigest（sha256:）、evidenceRefs、status、targets、note。
- status 枚举为 verified/pending/rejected/superseded；pending 不是永久跳过，rejected＝被源码证伪或一次性噪音。
- sourceRefs 只用逻辑标识（repo:plan:/git:commit:/zcode:memory:），严禁写入本机用户名、HOME 绝对路径、凭据或原始对话全文。
