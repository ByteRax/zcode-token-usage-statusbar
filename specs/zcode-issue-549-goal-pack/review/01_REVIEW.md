# 01 · 方案复审与证据边界

## 已知需求与证据（2026-11-30 阅读远端）

Issue #549：项目多时仅靠名称识别；ZCode 4.0.0 的本地项目行默认文件夹图标；期望 Emoji 原串或 `lucide:rocket` 形式、双 Tab 搜索、恢复默认、侧栏/Composer/项目管理同步。Issue 提议插件自己的配置映射而非宿主 DB，且可先编辑弹窗+侧栏最小闭环。评论中维护者表示下一版加入。参考 Fork 自述 79 个 Lucide、独立 DB 迁移；本插件无需迁移。来源是 issue 原文、贡献者 README/源码与当前远端插件源码，并非实际安装包测量。

| 证据 | 路径（执行时重新验证） | 含义 |
|---|---|---|
| 项目菜单增强 | `src/overlay/05-project-open-folder.js`、`specs/project-open-folder-menu.md` | `virtual-project-row`、`data-project-host`、Radix portal、有限 Fiber 上溯、右键来源记录、`zuOpfRootsFromRow`。首根仅用于打开文件夹，不是项目身份；现有非 collection 注入项有键盘导航不足。 |
| 状态与偏好 | `src/overlay/00-boot-state-i18n.js`、`09-instance-settings-and-notes.js` | 已有 localStorage 展示偏好、插件状态与设置；本功能不可另建互相竞争的真值。 |
| 进程桥 | `inject-main.cjs`、`runtime_lock.py` | `trustedSender`、受限请求、回执、原子配置事务和锁；当前 `inject-main.cjs` 是冷文件。不得把现有 config lock 与新文件的锁错误混用。 |
| 生命周期 | `src/overlay/03-deterministic-turns-and-verbs.js`、`12-instance-mount-and-boot.js` | 全局 dispose、代际守卫，单例不进入 pane 级实例。确认真实接缝。 |
| 分片构建 | `scripts/build_overlay.py`、`src/overlay/06-instance-dom-and-styles.js`、`sync_plugin.py` | 字典序拼接、闭包锚点、VERSION 只在提交前变更、构建产物及副本同步。 |
| 回归基础 | `tests/overlay-project-open-folder.test.cjs`、`tests/overlay-lifecycle.test.cjs`、`tests/inject-main-lifecycle.test.cjs`、`tests/test_config_transactions.py` | 复用测试助手；新增真实行为断言。 |
| 贡献者 UI | `packages/ui/src/project-sidebar/{ProjectIconGlyph,ProjectIconPicker,ProjectEditor,ProjectNodeContent,ProjectComposerMenu,ProjectManagementRow}.tsx`、`project-icons.ts`、`CONTRACT.md` | React/TS 实现可参考语义；Composer、管理行存在 `data-project-id` 线索；Editor 有 `virtual-project-name/save` 等线索。未经实际 app.asar 取证不得当稳定选择器。 |
| 宿主项目契约 | Fork 的 `CONTRACT.md`、`ProjectDirectoryProvider`、`ProjectEditor` | Host+projectId 才能区分项目；本地 folder/folders open/closed，远程图标承载连接状态；软删除/恢复必须区分原 ID 与新 ID。 |
| 测试与发布纪律 | `.zcode/rules/tests.md`、`repo-workflow.md`、`install-release.md`、`.zcode/skills/zcode-issue-pr-resolver/SKILL.md`、`scripts/check_all.py` | 全量使用看门狗，固定被审 SHA，Refs #549，先回复再关闭，不默认部署/发版。 |

## 复审决策（本包默认）

1. 不直接修改 ZCode `projects` 表或任何原生迁移，不需要运行 Fork；只读源码、app.asar 指纹与当前 DOM 取证。现有 ZCode 官方开源源码与发行 app.asar 可能不一致，不能互相冒充。
2. 路径映射不是主键；优先证实 `(host/profile namespace, projectId)`，缺身份不猜。首根、多根顺序、项目名、当前任务、路径文本均不允许单独当身份。旧版本无稳定 ID 默认不增强，路径兼容另行证明唯一性并设计迁移后才能实现。
3. 初版由受限主进程存储提供跨窗口共享状态；独立 JSON 不是凭据文件，不允许 renderer 任意写路径。基于条目条件更新处理并发、使用 revision 判定乱序，失败不假装保存。
4. 在编辑弹窗内推荐独立“应用图标”作为可验证回退；若宿主有可靠保存成功事件与身份，采用随保存提交的草稿流程。不得监听通用点击然后假定保存成功。独立提交必须显式解释“仅应用图标，不修改项目其它字段”。新建项目需真实 ID，不在预创建时落配置。
5. 默认图标是宿主原生节点和状态，不自己画一个 Folder 代替原生的 FolderOpen/FoldersOpen/远程状态。优先非破坏性注入、可逆隐藏、严格标记所有权。
6. 远程项目先保留原生连接状态；若有准确的独立 Host 身份与不破坏布局的图标位置才支持 P1，否则保留默认。WorkBuddy、油猴端不得接收本地私有映射或注册桌面观察器。
7. Emoji 不能只判断 `Extended_Pictographic`；旗帜、keycap、ZWJ、VS、肤色需要支持。初版采用固定精选 Emoji 原串白名单，搜索与显示同源；任意粘贴非白名单值不做，避免接受夹杂普通文字或不可见字符。Lucide 须登记键且本地静态 SVG 安全构建，不接收用户 SVG。
8. 颜色默认跟随主题，P1 仅语义化预设 token，不能改主题文本/背景。去掉上一版“分别开关 Composer / 管理页同步”建议：一致性优先，默认三个位置一致，只有总开关；避免出现不一致的用户配置。
9. P0 选择器/图标管理按需构建，事件驱动，不进聊天流式热路径，不做全文档轮询；虚拟节点复用必须重新核对身份。关闭、热重载、卸载/窗口销毁须完整清理；新旧主/渲染协议不兼容时无写入、保留默认。
10. 上一版建议 6 个新增分片是候选，不要求为分层而分层。先对现有构建排序、切片测试、闭包约束做验证，按责任最小拆分。不要为使本功能通过放宽其他行为断言。
11. 当前仓库 MIT；贡献者 Fork Apache-2.0；Lucide 原始资源许可及任何 Emoji/关键词来源须实际核实，不凭印象声明。优先独立编写代码和精选数据；如复制，保留上游版权、许可证、NOTICE（若存在）、修改说明及第三方声明，无法确认则不使用。不能把第三方代码当作本项目 MIT 独占。
12. PR 关联用 `Refs #549`，而非上一版 `Closes #549`；源码合入并回读后先回复贡献者再关闭。未发版不得写“已发布”；不默认部署真实 runtime。真实运行时变更验证与发布链分别报告。

## 风险登记

| ID | 风险 | 等级 | 处理/门禁 |
|---|---|---|---|
| R1 | 同名/同路径、远程身份碰撞 | 高 | 唯一稳定 ID 证据；失败不写不渲染 |
| R2 | React 虚拟列表回收/portal 竞态 | 高 | 独立适配器、节点签名、卸载恢复、夹具+真机 |
| R3 | 宿主保存失败/取消仍写图标 | 高 | 真实成功事件或独立提交明确语义 |
| R4 | IPC 越权/配置并发或损坏 | 高 | 白名单、固定路径、事务、回执、冲突测试 |
| R5 | 宿主原生图标/远程状态被破坏 | 高 | 可逆注入、原生恢复、版本能力探测 |
| R6 | 热路径卡顿/observer 自激 | 高 | 观察容器、合批、计数/真实性能基线 |
| R7 | 旧版主进程、新版 overlay 不匹配 | 高 | 版本握手；禁用写操作；重启明确提示 |
| R8 | 键盘菜单不可用、焦点逃逸 | 中 | 真实菜单测试；独立可达入口 |
| R9 | 许可证、外部注入指令 | 高 | 来源扫描、独立实现、许可检查 |
| R10 | 并发开发/版本号冲突/错误合并 | 高 | 独占树、最新 main、SHA 门禁、resolver |
| R11 | 缺 Windows/实际 app.asar/Electron | 高 | 诚实未验、保留 draft/local，禁止合并 |
| R12 | 需求膨胀为大型项目管理 | 中 | P0/P1 明确，P2+ 不做 |
