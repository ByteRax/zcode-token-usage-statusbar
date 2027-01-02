    /* ---------- 编辑器 100% 复刻（参考项目 .ag-cl-composer 体系；原 T049/T050/T051/T052/T061/T072/T073 演进）----------
       区块（全部渲染进壳层既有挂载点，不新增挂载点）：
       ① .zc-quick 快捷建话题行（宿主 #zc-quick-topic 优先——54-list 的左列容器，缺席回退壳层
          #zc-quick；弹幕行恒留 #zc-quick 归 quick 模块，重建后经 ZC.quick.render() 接回）：
          占位「输入一个标题回车即可直接创建新话题 (Issue)...」＋[直接创建]（回车同）＋[写详情/贴图]。
          直接创建＝标题 2–200 字校验后直接 community_topic{title, body:环境签名, category:"discussion"}
          （无确认框；环境信息按 2026-12-29 B5 裁决保持现行为）；成功 toast「已创建新话题 #n 并切入
          讨论串。」、写后联动（ZC.list.markFresh＋ZC.filters.reload 静默刷新）并经 ZC.select(n) 选中新帖。
          写详情＝标题带入新话题抽屉。
       ② #zc-composer 富态回帖编辑器（form.zc-comp.is-rich，结构与交互逐条对齐 editor.md §2/§5）：
          未选话题也恒渲染（参考 buildThreadComposer 同款），目标缺省＝留言板帖（ZC.quick.state().issue，
          常量 1102 兜底）；拖高手柄（10 点阵，拖高／键盘 ±24／Home·Enter·双击复位，动态上限
          max(160,min(520,列高×0.65))）
          → 顶部行（[编辑|预览] 页签 role=tablist ＋ 工具条 B I code quote list image expand 七钮）
          → 插入图片弹层（流内 hidden 切换；URL 仅 HTTPS 或本机回环，Enter＝应用，IME 键只拦不提交）
          → 上传反馈条（流内 hidden，由 63-upload 经 ZC.composer.feedback 驱动）
          → textarea（rows=3 maxLength=4000，占位「直接双向回帖至 #{number}（{title 截 32}），回车发送...」）
          → 预览框（预览态显示，共用 ZC.markdown.render，空态「暂无可预览内容.」）
          → 底部行（目标胶囊＝滚回详情顶部＋键位提示｜连接 GitHub 迷你钮＋发送回帖＋打开原帖）。
       ③ #zc-composer 新话题抽屉（.zc-drawer；顶栏「新话题」与快捷行「写详情/贴图」进入）：打开时在
          #zc-app 置 data-zc-mode="new-issue"（关闭移除，W2 栅格据此占满右列）。面板头（issueOpen 图标＋
          「开新话题（新建 GitHub Issue）」＋[‹ 返回讨论串]）→ 说明文 → 分类下拉（三项 feedback／
          feature／bug，标签与说明照参考；切分类只记状态不改草稿，打开／关闭不复位，发布成功才复位
          feedback）→ 标题（2–200）→ 详情编辑区（同款页签／工具条／textarea，maxLength 15000；正文
          可留空仅凭标题创建，非空但 <3 或 >15000 拒绝）→ 「附加环境信息」勾选＋环境预览小字（既有
          envFrom 白名单两行）→ 底部 [⤴ 立即发布到 GitHub 并开聊]（主，无确认框；载荷带 category，
          服务端负责标题前缀）＋[⧉ 在浏览器预填打开]。快捷行与抽屉共用草稿键 new。
       ④ 内联授权条 .zc-auth-bar（回复形态在 #zc-composer 顶部；抽屉形态在表单之后、底栏之前）——全部连接入口都走它：
          编辑器发送失败（not_connected／not_logged_in）、底部「连接 GitHub」迷你钮、以及外部
          ZC.composer.connect(null)（我的参与游客连接、限流卡连接）。模态连接框退役；gh 直连失败自动
          转设备码（自动复制＋自动打开），条上两态切换：未开始 [浏览器免密连接 GitHub]＋[复制草稿去
          GitHub 打开]；进行中 [复制验证码]＋[取消]（验证码 code 标签在场，轮询间隔夹紧 0.8–15s）。
          授权成功 toast 并重放冻结快照恰一次（话题／回复／表情自动重放；编辑／删除回各自确认框）。
       纪律（保留既有安全面）：
       - 回复／新话题发送无确认框（照参考）：Enter（非 Shift、非 IME）直接发送；发送前 SENSITIVE_RE
         敏感串拒绝 toast、空内容 toast、超 4000 toast；发送中按钮禁用文案「发送中...」；成功清草稿、
         toast「已真实回帖至 #n」＋动作钮「查看原楼层」；其它失败 toast 回帖失败：{msg}，草稿保留。
       - unknown_outcome／写入客户端超时：只给「先查是否已发出」（community_comment_verify，since 取
         发送时刻；话题只有「知道了」），绝不自动重发——浮层仍在 #zc-dialog。
       - 草稿持久化保留（静默防抖 400ms 经 community_draft_get/set/drop，身份键扩展侧取）；「清除草稿」
         按钮与字数计数移除（参考无）。发布成功才 drop。
       - FIX-015 账号隔离：提交快照冻结提交时刻的身份键（snapshot.identityKey）；结算（成功清稿／
         失败回填／unknown 恢复／核对确认）时对账当前身份，不一致＝写请求在途期间已换号——跳过
         一切草稿读写（A 的内容不回填 B 的编辑器、不落 B 的草稿桶、不误删 B 的同键草稿）。
         身份切换分支（zcComposerOnState）先清内存与编辑器里的旧身份草稿再拉新身份的草稿。
       - 反馈模板／环境信息移出回复编辑器：模板＝抽屉分类下拉，环境＝抽屉勾选（envBlockFrom 纯函数
         白名单不变）。本人评论管理（T072）保留：编辑仍经「公开修改这条评论」确认框、删除仍二次确认
         （Enter 不触发）；unknown 走单条核对三分支。
       - IME：compositionstart/end＋isComposing／keyCode 229 双判，合成中的 Enter 不发送；编辑器内
         keydown 一律 stopPropagation（不触发宿主聊天快捷键）；浮层内 Enter 永不提交。
       - 宿主桥只经 ZC.api（callTool）与 zcComposerOpenExternal（window.zcode 全文件恰两处直引：
         openExternal 助手＋草稿直连封装）。 */
    var ZC_COMPOSER = {
      mode: null, composing: false, sending: false, connecting: false,
      oauth: null,        /* 设备码授权会话：{phase, userCode, verificationUri, interval, timer, copied, job} */
      connectJob: null,   /* 在途连接任务：{snapshot, resolve, promise}；gh＋设备码整条流程唯一 */
      authShow: false,    /* 内联授权条可见（未连接待发动作／外部 connect 入口） */
      draft: { title: "", body: "" },
      snapshot: null, unknown: null, connectError: "", detailTitle: "", unsubDetail: null,
      dialogState: null, seenIssue: null, draftTimer: null, identity: "guest", draftGen: 0,
      unsub: null, styleEl: null, listeners: [], toastTimer: null, toastShowTimer: null, toastHideTimer: null,
      quickEl: null, quickStartEl: null, quickFullEl: null,
      core: null,          /* 回帖编辑器核心（页签/工具条/弹层/反馈条/textarea/预览/底行） */
      drawerCore: null,    /* 抽屉详情编辑核心 */
      dTitleEl: null, dEnvEl: null, dPublishEl: null, dCatEl: null,
      publishEl: null, miniConnectEl: null,
      gripEl: null, height: 78, expanded: false, dragging: false,
      envChecked: true, dCat: "feedback",   /* 环境签名开关缺省勾选（参考 issueForm.includeEnv 缺省 true）；分类缺省 feedback，成功后才复位 */
      /* T072 本人评论管理（保留）：editing＝编辑中的评论快照；pendingDelete＝删除确认中的目标；
         replyBackup＝进入编辑前的回复草稿备份（退出恢复）。 */
      editing: null, pendingDelete: null, replyBackup: null, dialogDeleteEl: null,
      dialogPublishEl: null, dialogCancelEl: null, dPublishText: null, editPendingBody: null
    };
    var ZC_COMPOSER_DEFAULT_HEIGHT = 78;
    var ZC_COMPOSER_MIN_HEIGHT = 60;
    var ZC_COMPOSER_MAX_HEIGHT = 540;
    var ZC_COMPOSER_EXPANDED_HEIGHT = 240;
    var ZC_COMPOSER_TITLE_MAX = 200;
    var ZC_COMPOSER_BODY_MAX = 4000;
    var ZC_COMPOSER_ISSUE_BODY_MAX = 15000;   /* 新话题正文上限（参考 MAX_ISSUE_BODY_LEN）；可留空仅凭标题创建 */
    var ZC_COMPOSER_BOARD_ISSUE = 1102;       /* 留言板帖号：未选话题时回复编辑器的缺省目标（已知差异 h 同款常量口径） */
    var ZC_COMPOSER_TOAST_MS = 2600;          /* 无动作 toast 停留时长（参考 showToastOn 同款） */
    var ZC_COMPOSER_TOAST_ACTION_MS = 5000;   /* 带动作钮 toast 停留时长 */
    var ZC_COMPOSER_TOAST_CLIP = 120;         /* toast 文本按码点截断上限（超出以 … 收尾） */
    var ZC_COMPOSER_TOAST_SHOW_MS = 16;       /* 显示后加 is-shown 类的延迟（给 CSS 过渡留一帧） */
    var ZC_COMPOSER_TOAST_HIDE_MS = 180;      /* 摘类后到 hidden 的延迟（等过渡走完） */
    var ZC_COMPOSER_DRAFT_MS = 400;     /* 输入防抖：停手 400ms 才落一次草稿 */
    /* 写入链错误码 → composer.error.* 词条（unknown_outcome 走先查再重试；conflict／not_found 在
       T072 评论管理链有专门文案，也不入此表）——用于失败 toast 的 {msg} 与管理链文案 */
    var ZC_COMPOSER_ERRCODES = { invalid_input: 1, not_connected: 1, locked: 1, rate_limited: 1, network: 1, write_failed: 1, gh_not_installed: 1, not_logged_in: 1, busy: 1, forbidden: 1 };
    /* 抽屉分类三类（参考 ISSUE_CATEGORIES：feedback／feature／bug；快捷行发 discussion）。
       分类只记状态（issueForm.category 同款）：切分类不改草稿，发布载荷带 category，服务端加标题前缀。 */
    var ZC_COMPOSER_TEMPLATES = ["feedback", "feature", "bug"];
    var ZC_COMPOSER_STRINGS = {
      zh: {
        "composer.quick.placeholder": "输入一个标题回车即可直接创建新话题 (Issue)...",
        "composer.quick.aria": "输入标题直接创建新话题",
        "composer.quick.start": "直接创建",
        "composer.quick.full": "写详情/贴图",
        "composer.comp.input.aria": "社区实时讨论输入框",
        "composer.comp.resize.aria": "拖动调整输入框高度（双击还原默认）",
        "composer.comp.expand.aria": "展开输入框高度",
        "composer.comp.restore.aria": "还原输入框默认高度",
        "composer.comp.tab.write": "编辑",
        "composer.comp.tab.preview": "预览",
        "composer.comp.preview.empty": "暂无可预览内容.",
        "composer.comp.key.hint": "Enter 发送 · Shift+Enter 换行",
        "composer.comp.reply.target": "回复 #{number}",
        "composer.comp.reply.targetPr": "跟进 PR #{number}",
        "composer.comp.placeholder": "直接双向回帖至 #{number}（{title}），回车发送...",
        "composer.comp.placeholderSimple": "直接双向回帖至 #{number}，回车发送...",
        "composer.toolbar.label": "格式工具栏",
        "composer.tool.bold": "加粗",
        "composer.tool.italic": "斜体",
        "composer.tool.code": "代码",
        "composer.tool.quote": "引用",
        "composer.tool.list": "列表",
        "composer.tool.image": "插入图片 / GIF",
        "composer.media.urlPh": "粘贴图片或 GIF 的 HTTPS 链接...",
        "composer.media.altPh": "图片说明 (选填)",
        "composer.media.apply": "插入",
        "composer.media.invalid": "请输入有效的 HTTPS 图片或 GIF 链接.",
        "composer.media.pick": "选择本地图片上传",
        "composer.media.close": "关闭",
        "composer.media.fallback": "改用外链插入",
        "composer.media.configure": "去配置",
        "composer.btn.send": "发送回帖",
        "composer.btn.sending": "发送中...",
        "composer.btn.openOriginal": "打开原帖",
        "composer.btn.connectMini": "连接 GitHub",
        "composer.toast.posted": "已真实回帖至 #{number}",
        "composer.toast.viewFloor": "查看原楼层",
        "composer.toast.empty": "请输入讨论内容后再发送。",
        "composer.toast.tooLong": "回帖长度不能超过 4000 字。",
        "composer.toast.failed": "回帖失败：{msg}",
        "composer.toast.topicFailed": "新建话题失败：{msg}",
        "composer.toast.issueBody": "话题正文至少输入 3 个字符。",
        "composer.toast.sensitive": "检测到本机敏感路径或密钥片段，已自动拦截。",
        "composer.toast.titleLength": "话题标题需为 2 到 200 个字符.",
        "composer.toast.created": "已创建新话题 #{number} 并切入讨论串。",
        "composer.connect.need": "需要连接 GitHub 账号才能发布",
        "composer.connect.needTopic": "需要免密连接 GitHub 账号才能在插件内直接开新话题",
        "composer.connect.needReply": "需要免密连接 GitHub 账号才能直接回帖至 #{number}",
        "composer.connect.needManage": "需要免密连接 GitHub 账号才能管理评论",
        "composer.connect.needReact": "需要免密连接 GitHub 账号才能添加表情回应",
        "composer.connect.button": "浏览器免密连接 GitHub",
        "composer.connect.connecting": "授权中...",
        "composer.connect.fallback": "复制草稿去 GitHub 打开",
        "composer.connect.fail": "连接失败：{message}",
        "composer.oauth.copy": "复制验证码",
        "composer.oauth.codeHint": "验证码 {code}（已复制）· 在浏览器确认后将自动提交",
        "composer.oauth.codeHintPlain": "验证码 {code} · 在浏览器确认后将自动提交",
        "composer.oauth.failed": "GitHub 授权未完成或已取消。",
        "composer.unknown.topic": "结果未知，可能已发布，请先刷新列表确认",
        "composer.unknown.comment": "结果未知，可能已发出",
        "composer.unknown.check": "先查是否已发出",
        "composer.unknown.checking": "查询中…",
        "composer.unknown.recheck": "稍后再查",
        "composer.unknown.recheckNote": "查询没有完成，可稍后再查",
        "composer.unknown.posted": "已发出",
        "composer.unknown.notPosted": "未发现已发出的评论，可重新编辑后再发布",
        "composer.unknown.topicNotPosted": "未发现已发出的话题，可重新编辑后再发布",
        "composer.toast.viewTopic": "查看新话题",
        "composer.unknown.close": "知道了",
        "composer.toast.connected": "已连接 @{login}，请在确认框中继续。",
        "composer.toast.connectedReady": "已连接 GitHub @{login}，现在可双向直发。",
        "composer.toast.authAutoSubmit": "已连接 @{login}，正在自动完成提交...",
        "composer.toast.draftCopied": "已复制草稿，正在打开 GitHub 原帖...",
        "composer.error.required": "请填写标题",
        "composer.error.invalid_input": "内容不符合要求",
        "composer.error.not_connected": "尚未连接 GitHub，无法发布",
        "composer.error.locked": "帖子已锁定，无法回复",
        "composer.error.rate_limited": "发布过于频繁，请稍后再试",
        "composer.error.network": "网络异常，请稍后重试",
        "composer.error.write_failed": "发布失败，请稍后重试",
        "composer.error.gh_not_installed": "未安装 gh 命令行工具，无法发布",
        "composer.error.not_logged_in": "gh 未登录，请重新连接",
        "composer.error.busy": "上一笔还在提交中，请稍候",
        "composer.error.forbidden": "没有权限修改这条评论",
        "composer.edit.banner": "正在编辑评论",
        "composer.edit.exit": "退出编辑",
        "composer.edit.applied": "评论已更新",
        "composer.edit.conflict": "评论已变化，请重新载入",
        "composer.edit.notFound": "评论已不存在，请刷新",
        "composer.edit.unknown": "结果未知，修改可能已生效",
        "composer.edit.check": "先查是否已生效",
        "composer.edit.notApplied": "修改未生效：评论内容与提交时不同，请重新载入后再试",
        "composer.confirm.scope.edit": "将以当前 GitHub 账号公开修改这条评论",
        "composer.confirm.title": "确认发布",
        "composer.confirm.noBody": "（无正文）",
        "composer.confirm.cancel": "取消",
        "composer.confirm.publish": "发布",
        "composer.delete.title": "确认删除评论",
        "composer.delete.scope": "将以当前 GitHub 账号从 {repo} 公开删除这条评论（#{number} · {time}）",
        "composer.delete.confirm": "删除",
        "composer.delete.deleting": "删除中…",
        "composer.delete.done": "评论已删除",
        "composer.delete.unknown": "结果未知，删除可能已生效",
        "composer.delete.check": "先查是否已删除",
        "composer.delete.stillThere": "评论仍在，可重试删除",
        "composer.quote.deleted": "[已删除用户]",
        "composer.reaction.connect": "回应需要先连接 GitHub",
        "composer.reaction.synced": "已同步表情回应至 GitHub",
        "composer.reaction.uncertain": "回应结果未知，请稍后刷新确认",
        "composer.cat.feedback": "讨论与交流",
        "composer.cat.feedbackDesc": "经验分享、问题求助与综合交流",
        "composer.cat.feature": "功能建议 Feature",
        "composer.cat.featureDesc": "提出新能力构想或交互改进建议",
        "composer.cat.bug": "问题反馈 Bug",
        "composer.cat.bugDesc": "反馈卡顿、异常、样式错位或回归问题",
        "composer.drawer.title": "开新话题（新建 GitHub Issue）",
        "composer.drawer.back": "返回讨论串",
        "composer.drawer.sub": "在插件内直接新建真实 Issue，发布后即刻同步成为左侧独立话题频道开聊。",
        "composer.drawer.category": "话题类型",
        "composer.drawer.categoryAria": "选择话题类型",
        "composer.drawer.fieldTitle": "话题标题",
        "composer.drawer.titlePh": "一句话说清你的话题、建议或遇到的问题...",
        "composer.drawer.fieldBody": "补充内容 (选填, 可留空直接仅凭标题创建, 支持 Markdown 与 图片/GIF)",
        "composer.drawer.bodyPh": "选填背景、步骤或图片/GIF 链接 (支持 Markdown, 可直接留空创建)...",
        "composer.drawer.publish": "立即发布到 GitHub 并开聊",
        "composer.drawer.publishing": "发布中...",
        "composer.drawer.prefill": "在浏览器预填打开",
        "composer.env.append": "附加环境信息",
        "composer.env.title": "发布时在正文末尾追加系统及系统版本、ZCode 版本、插件版本；编辑器里的正文不会被改写",
      },
      en: {
        "composer.quick.placeholder": "Type a title and press Enter to create a new Issue directly...",
        "composer.quick.aria": "Topic title for a new issue",
        "composer.quick.start": "Create",
        "composer.quick.full": "Add Details",
        "composer.comp.input.aria": "Community discussion input",
        "composer.comp.resize.aria": "Drag to resize editor height (double-click to reset)",
        "composer.comp.expand.aria": "Expand editor height",
        "composer.comp.restore.aria": "Restore default editor height",
        "composer.comp.tab.write": "Write",
        "composer.comp.tab.preview": "Preview",
        "composer.comp.preview.empty": "Nothing to preview yet.",
        "composer.comp.key.hint": "Enter to send · Shift+Enter for newline",
        "composer.comp.reply.target": "Reply #{number}",
        "composer.comp.reply.targetPr": "Follow PR #{number}",
        "composer.comp.placeholder": "Reply directly to #{number} ({title}), press Enter to send...",
        "composer.comp.placeholderSimple": "Reply directly to #{number}, press Enter to send...",
        "composer.toolbar.label": "Formatting toolbar",
        "composer.tool.bold": "Bold",
        "composer.tool.italic": "Italic",
        "composer.tool.code": "Code",
        "composer.tool.quote": "Quote",
        "composer.tool.list": "List",
        "composer.tool.image": "Insert Image / GIF",
        "composer.media.urlPh": "Paste image or GIF HTTPS URL...",
        "composer.media.altPh": "Caption (optional)",
        "composer.media.apply": "Insert",
        "composer.media.invalid": "Please enter a valid HTTPS image or GIF URL.",
        "composer.media.pick": "Choose Local Image",
        "composer.media.close": "Close",
        "composer.media.fallback": "Insert HTTPS URL",
        "composer.media.configure": "Set up",
        "composer.btn.send": "Send Reply",
        "composer.btn.sending": "Sending...",
        "composer.btn.openOriginal": "Open Original",
        "composer.btn.connectMini": "Connect GitHub",
        "composer.toast.posted": "Published reply to #{number}",
        "composer.toast.viewFloor": "View on GitHub",
        "composer.toast.empty": "Enter a message before posting.",
        "composer.toast.tooLong": "Reply must be 4000 characters or fewer.",
        "composer.toast.failed": "Failed to publish reply: {msg}",
        "composer.toast.topicFailed": "Failed to create Issue: {msg}",
        "composer.toast.issueBody": "Topic details must be at least 3 characters.",
        "composer.toast.sensitive": "Blocked potential local private path or secret token.",
        "composer.toast.titleLength": "Topic title must be between 2 and 200 characters.",
        "composer.toast.created": "Created topic #{number} and synced to hub.",
        "composer.connect.need": "Connect your GitHub account to publish",
        "composer.connect.needTopic": "Connect GitHub to publish this new topic directly",
        "composer.connect.needReply": "Connect GitHub to post directly to #{number}",
        "composer.connect.needManage": "Connect GitHub to manage your comments",
        "composer.connect.needReact": "Connect GitHub to add reactions",
        "composer.connect.button": "Passwordless GitHub Auth",
        "composer.connect.connecting": "Authorizing...",
        "composer.connect.fallback": "Copy & Open GitHub",
        "composer.connect.fail": "Connect failed: {message}",
        "composer.oauth.copy": "Copy Code",
        "composer.oauth.codeHint": "Code {code} (copied) · Confirm in browser, auto-submitting next...",
        "composer.oauth.codeHintPlain": "Code {code} · Confirm in browser, auto-submitting next...",
        "composer.oauth.failed": "GitHub authorization failed or cancelled.",
        "composer.unknown.topic": "Outcome unknown; it may have been published. Check the topic list first",
        "composer.unknown.comment": "Outcome unknown; the reply may have been posted",
        "composer.unknown.check": "Check whether it was posted",
        "composer.unknown.checking": "Checking…",
        "composer.unknown.recheck": "Check again later",
        "composer.unknown.recheckNote": "The lookup did not finish; you can check again later",
        "composer.unknown.posted": "It was posted",
        "composer.unknown.notPosted": "No posted reply was found; you can edit and publish again",
        "composer.unknown.topicNotPosted": "No posted topic was found; you can edit and publish again",
        "composer.toast.viewTopic": "View topic",
        "composer.unknown.close": "Got it",
        "composer.toast.connected": "Connected to @{login}; continue in the dialog.",
        "composer.toast.connectedReady": "GitHub connected (@{login}). Two-way write ready.",
        "composer.toast.authAutoSubmit": "GitHub connected (@{login}). Completing your submission...",
        "composer.toast.draftCopied": "Draft copied. Opening GitHub thread...",
        "composer.error.required": "Enter a title",
        "composer.error.invalid_input": "Content does not meet the requirements",
        "composer.error.not_connected": "GitHub is not connected; publishing is unavailable",
        "composer.error.locked": "This topic is locked and cannot be replied to",
        "composer.error.rate_limited": "Publishing too frequently; try again later",
        "composer.error.network": "Network error; try again later",
        "composer.error.write_failed": "Publishing failed; try again later",
        "composer.error.gh_not_installed": "The gh CLI is not installed; publishing is unavailable",
        "composer.error.not_logged_in": "gh is not logged in; connect again",
        "composer.error.busy": "Previous submission is still in progress; please wait",
        "composer.error.forbidden": "You are not allowed to modify this comment",
        "composer.edit.banner": "Editing a comment",
        "composer.edit.exit": "Exit editing",
        "composer.edit.applied": "Comment updated",
        "composer.edit.conflict": "The comment has changed; reload it before editing",
        "composer.edit.notFound": "The comment no longer exists; refresh",
        "composer.edit.unknown": "Outcome unknown; the edit may have been applied",
        "composer.edit.check": "Check whether it was applied",
        "composer.edit.notApplied": "The edit was not applied: the comment differs from the submitted text; reload and try again",
        "composer.confirm.scope.edit": "This comment will be publicly edited under the current GitHub account",
        "composer.confirm.title": "Confirm publishing",
        "composer.confirm.noBody": "(no body)",
        "composer.confirm.cancel": "Cancel",
        "composer.confirm.publish": "Publish",
        "composer.delete.title": "Confirm comment deletion",
        "composer.delete.scope": "This comment will be publicly deleted from {repo} under the current GitHub account (#{number} · {time})",
        "composer.delete.confirm": "Delete",
        "composer.delete.deleting": "Deleting…",
        "composer.delete.done": "Comment deleted",
        "composer.delete.unknown": "Outcome unknown; the deletion may have been applied",
        "composer.delete.check": "Check whether it was deleted",
        "composer.delete.stillThere": "The comment still exists; you can retry deletion",
        "composer.quote.deleted": "[deleted user]",
        "composer.reaction.connect": "Connect GitHub to react",
        "composer.reaction.synced": "Reaction synced to GitHub",
        "composer.reaction.uncertain": "Reaction outcome unknown; refresh later to confirm",
        "composer.cat.feedback": "Discussion & Feedback",
        "composer.cat.feedbackDesc": "General discussion, questions, and ideas",
        "composer.cat.feature": "Feature Request",
        "composer.cat.featureDesc": "Propose new features or improvements",
        "composer.cat.bug": "Bug Report",
        "composer.cat.bugDesc": "Report freezes, glitches, or regressions",
        "composer.drawer.title": "Start a New Topic (New GitHub Issue)",
        "composer.drawer.back": "Back to Thread",
        "composer.drawer.sub": "Created directly as a real GitHub Issue and synced into this hub immediately.",
        "composer.drawer.category": "Topic Category",
        "composer.drawer.categoryAria": "Select topic category",
        "composer.drawer.fieldTitle": "Topic Title",
        "composer.drawer.titlePh": "Concise summary of your topic, idea, or issue...",
        "composer.drawer.fieldBody": "Details (optional — leave blank to create with title only, supports Markdown & images/GIFs)",
        "composer.drawer.bodyPh": "Optional context, steps, or image/GIF links (Markdown supported; leave blank to create directly)...",
        "composer.drawer.publish": "Publish to GitHub & Chat",
        "composer.drawer.publishing": "Submitting...",
        "composer.drawer.prefill": "Prefill in Browser",
        "composer.env.append": "Attach environment info",
        "composer.env.title": "Appends the OS and version, ZCode version and plugin version to the posted body; the editor text is never modified",
      }
    };
    function zcComposerT(key, vars) {
      return zcT("composer." + key, vars);
    }
    function zcComposerTrack(node, type, fn) {
      node.addEventListener(type, fn);
      ZC_COMPOSER.listeners.push({ node: node, type: type, fn: fn });
    }
    /* 清掉引用已脱离文档节点的监听记录（浮层按钮按次重建，防数组无界增长） */
    function zcComposerSweep() {
      ZC_COMPOSER.listeners = ZC_COMPOSER.listeners.filter(function (entry) {
        if (entry.node.isConnected) return true;
        entry.node.removeEventListener(entry.type, entry.fn);
        return false;
      });
    }
    /* 宿主桥只经 ZC.api（callTool）与这里的 openExternal；页面不直接联网。
       桥的契约是 openExternal({ href })（宿主 aliasRuntime 读 input.href）：传字符串时 href 为 undefined，
       宿主按 invalid link 拒绝且桥自己吞掉错误，表现成「点了没反应」（2026-12-28 真机）。 */
    function zcComposerOpenExternal(url) {
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.openExternal !== "function") return;
      if (typeof url !== "string" || !url) return;
      try { bridge.openExternal({ href: url }); } catch (e) { /* 桥拒绝不冒泡成未捕获异常 */ }
    }
    function zcComposerIssue() {
      var n = ZC.state ? ZC.state.currentIssue : null;
      return typeof n === "number" && isFinite(n) && n > 0 && n % 1 === 0 ? n : null;
    }
    /* 参考项目同款 IME 双判：isComposing 或 keyCode 229（合成确认键） */
    function zcComposerIme(ev) {
      return !!(ev && (ev.isComposing === true || ev.keyCode === 229));
    }
    /* 派发 input 事件（真 DOM 走 Event 构造；测试桩有 fire）。工具条／上传插入后用它同步草稿。 */
    function zcComposerFireInput(el) {
      if (!el) return;
      if (typeof el.fire === "function") { el.fire("input", {}); return; }
      if (typeof el.dispatchEvent === "function" && typeof window !== "undefined" && typeof window.Event === "function") {
        try { el.dispatchEvent(new window.Event("input", { bubbles: true })); } catch (e) { /* 派发失败不阻断 */ }
      }
    }
    /* ---------- 草稿持久化（T050 保留）：键＝身份＋仓库＋帖号 ----------
       草稿工具直连 window.zcode.callTool（40-api 不动）；身份键由扩展侧从 auth.cacheKey() 取——
       页面不传、无法伪造；页面只带帖键（new／issue:<n>）。失败形状带 error 码，草稿链只看 ok。 */
    function zcComposerDraftCall(name, input) {
      var bridge = typeof window !== "undefined" ? window.zcode : null;
      if (!bridge || typeof bridge.callTool !== "function") return Promise.resolve({ ok: false, error: "unsupported" });
      var pending;
      try {
        pending = Promise.resolve(bridge.callTool(name, input));
      } catch (e) {
        return Promise.resolve({ ok: false, error: "unsupported" });
      }
      return pending.then(function (res) {
        var data = zcApiUnwrap(res);
        if (!data || typeof data !== "object" || data.ok !== true) {
          return { ok: false, error: data && typeof data.error === "string" && data.error !== "" ? data.error : "unknown" };
        }
        return { ok: true, data: data };
      }, function () { return { ok: false, error: "network" }; });
    }
    function zcComposerDraftGet(key) { return zcComposerDraftCall("community_draft_get", { key: key }); }
    function zcComposerDraftSet(key, draft) {
      return zcComposerDraftCall("community_draft_set", { key: key, title: draft.title, body: draft.body });
    }
    function zcComposerDraftDrop(key) { return zcComposerDraftCall("community_draft_drop", { key: key }); }
    /* 身份键：community_status／登录／断开的结果更新 ZC.state.communityIdentity（主控接线）；
       字符串取白名单形态，对象取 login；形状不明一律按游客——宁可空草稿不可串身份。 */
    function zcComposerIdentityKey() {
      var id = ZC.state ? ZC.state.communityIdentity : null;
      if (typeof id === "string" && /^(guest|user:[A-Za-z0-9-]{1,39})$/.test(id)) return id;
      var login = id && typeof id === "object" && typeof id.login === "string" ? id.login : "";
      if (/^[A-Za-z0-9-]{1,39}$/.test(login)) return "user:" + login;
      return "guest";
    }
    /* 帖键：新话题抽屉（含快捷行）＝new；回复＝issue:<正整数>；未选话题也是 new。 */
    function zcComposerDraftKey() {
      if (ZC_COMPOSER.mode === "topic") return "new";
      var issue = zcComposerIssue();
      return issue === null ? "new" : "issue:" + issue;
    }
    /* FIX-015 快照归属：提交时刻冻结的身份键与当前身份是否一致（旧快照无该键按原行为兼容）。
       不一致＝写请求在途期间账号已切换：A 的内容绝不回填／落盘到 B 的草稿桶，也绝不误删
       B 名下的同键草稿（结算时按「身份已切换」分支跳过一切草稿读写）。 */
    function zcComposerSnapshotOwned(snapshot) {
      return snapshot === null || snapshot === undefined ||
        typeof snapshot.identityKey !== "string" ||
        snapshot.identityKey === zcComposerIdentityKey();
    }
    function zcComposerSnapshotKey(snapshot) {
      return snapshot && snapshot.kind === "comment" && typeof snapshot.issue === "number" ? "issue:" + snapshot.issue : "new";
    }
    /* 快照回填／清稿的键：提交时刻的草稿键优先（未选话题的留言板回复草稿在 new 键，
       不能按 issue:1102 误落别家的记录）；旧快照（无 stamp）回退推导。 */
    function zcComposerSnapshotKeyOf(snapshot) {
      return snapshot && typeof snapshot.draftKey === "string" && snapshot.draftKey !== ""
        ? snapshot.draftKey
        : zcComposerSnapshotKey(snapshot);
    }
    function zcComposerCancelDraftTimer() {
      if (ZC_COMPOSER.draftTimer != null) { clearTimeout(ZC_COMPOSER.draftTimer); ZC_COMPOSER.draftTimer = null; }
    }
    /* 立即把内存草稿按给定帖键落盘：new 键带标题（话题草稿），issue 键只带正文（回复无标题）。 */
    function zcComposerPersistKey(key) {
      var s = ZC_COMPOSER;
      zcComposerDraftSet(key, { title: key === "new" ? s.draft.title : "", body: s.draft.body });
    }
    /* 输入防抖：停手 400ms 才保存；键在排定时器时捕获。T072：编辑模式挂起落盘。 */
    function zcComposerScheduleDraftSave() {
      var s = ZC_COMPOSER;
      if (s.editing) return;
      var key = zcComposerDraftKey();
      zcComposerCancelDraftTimer();
      s.draftTimer = setTimeout(function () {
        s.draftTimer = null;
        zcComposerPersistKey(key);
      }, ZC_COMPOSER_DRAFT_MS);
    }
    /* 按当前身份＋帖键拉取草稿并回显；代次守卫丢弃迟到回包；失败保留当前内存草稿。 */
    function zcComposerLoadDraft() {
      var s = ZC_COMPOSER;
      var key = zcComposerDraftKey();
      s.draftGen += 1;
      var gen = s.draftGen;
      zcComposerDraftGet(key).then(function (res) {
        if (gen !== s.draftGen) return;
        if (!res || !res.ok) return;
        var draft = res.data && res.data.draft && typeof res.data.draft === "object" ? res.data.draft : null;
        if (key === "new") s.draft.title = draft && typeof draft.title === "string" ? draft.title : "";
        s.draft.body = draft && typeof draft.body === "string" ? draft.body : "";
        zcComposerReflectDraft();
      }, function () { /* 拉取失败：保留当前内存草稿 */ });
    }
    function zcComposerHasControl(s) {
      for (var i = 0; i < s.length; i += 1) {
        var c = s.charCodeAt(i);
        if (c <= 31 || c === 127) return true;
      }
      return false;
    }
    /* ---------- 同步与回显 ---------- */
    function zcComposerSyncTitle(fromQuick) {
      var s = ZC_COMPOSER;
      if (fromQuick && s.quickEl) s.draft.title = s.quickEl.value;
      else if (s.dTitleEl) s.draft.title = s.dTitleEl.value;
    }
    function zcComposerSyncBody() {
      var core = ZC_COMPOSER.mode === "topic" ? ZC_COMPOSER.drawerCore : ZC_COMPOSER.core;
      if (core && core.textarea) ZC_COMPOSER.draft.body = core.textarea.value;
    }
    function zcComposerReflectDraft() {
      var s = ZC_COMPOSER;
      if (s.quickEl) s.quickEl.value = s.draft.title;
      if (s.dTitleEl) s.dTitleEl.value = s.draft.title;
      var core = s.mode === "topic" ? s.drawerCore : s.core;
      if (core && core.textarea) core.textarea.value = s.draft.body;
    }
    /* ---------- toast（复用 #zc-toast，可带一个动作按钮；跨路契约 ZC.composer.toast）----------
       单条制：新 toast 顶掉旧的；无动作停 2600ms、带动作停 5000ms；文本按码点截 120（超出以 … 收尾，
       代理对不劈半）。显示后约 16ms 给宿主加 is-shown 类（给全局 CSS 过渡留一帧），隐藏前先摘类、
       约 180ms 后 hidden=true 并清空——类与时长是本模块的职责，全局样式归 12-css-chrome。 */
    function zcComposerToastClip(text) {
      var raw = typeof text === "string" ? text : String(text === undefined || text === null ? "" : text);
      if (raw.length <= ZC_COMPOSER_TOAST_CLIP) return raw;
      var out = raw.slice(0, ZC_COMPOSER_TOAST_CLIP);
      var tail = out.charCodeAt(ZC_COMPOSER_TOAST_CLIP - 1);
      if (tail >= 0xD800 && tail <= 0xDBFF) out = out.slice(0, -1);   /* 不把代理对劈成两半 */
      return out + "…";
    }
    function zcComposerToastClearTimers() {
      var s = ZC_COMPOSER;
      if (s.toastTimer != null) { clearTimeout(s.toastTimer); s.toastTimer = null; }
      if (s.toastShowTimer != null) { clearTimeout(s.toastShowTimer); s.toastShowTimer = null; }
      if (s.toastHideTimer != null) { clearTimeout(s.toastHideTimer); s.toastHideTimer = null; }
    }
    function zcComposerToast(text, action) {
      var host = document.getElementById("zc-toast");
      if (!host) return;
      var act = action && typeof action === "object" && typeof action.fn === "function" ? action : null;
      zcComposerToastClearTimers();
      if (host.classList) host.classList.remove("is-shown");
      zcClear(host);
      host.appendChild(document.createTextNode(zcComposerToastClip(text)));
      if (act) {
        var btn = zcEl("button", { id: "zc-comp-toast-btn", class: "zc-btn zc-comp-toast-btn", type: "button", text: act.label });
        zcComposerTrack(btn, "click", function () { act.fn(); });
        host.appendChild(btn);
      }
      host.hidden = false;
      ZC_COMPOSER.toastShowTimer = setTimeout(function () {
        ZC_COMPOSER.toastShowTimer = null;
        if (host.classList) host.classList.add("is-shown");
      }, ZC_COMPOSER_TOAST_SHOW_MS);
      ZC_COMPOSER.toastTimer = setTimeout(function () {
        ZC_COMPOSER.toastTimer = null;
        if (host.classList) host.classList.remove("is-shown");
        ZC_COMPOSER.toastHideTimer = setTimeout(function () {
          ZC_COMPOSER.toastHideTimer = null;
          host.hidden = true;
          zcClear(host);
        }, ZC_COMPOSER_TOAST_HIDE_MS);
      }, act ? ZC_COMPOSER_TOAST_ACTION_MS : ZC_COMPOSER_TOAST_MS);
      zcComposerSweep();
    }
    function zcComposerErrorText(code) {
      return ZC_COMPOSER_ERRCODES[code] ? zcComposerT("error." + code) : zcT("error.unknown");
    }
    /* ---------- 快捷建话题行（宿主 #zc-quick-topic 优先、缺席回退 #zc-quick；参考 .ag-cl-quick-topic-bar） ---------- */
    function zcComposerQuickHost() {
      /* 54-list 的 C22 会在左列 #zc-list 内（面板头之后）提供专属容器 #zc-quick-topic：
         行渲染进它就不再占壳层 #zc-quick 槽位；容器缺席（旧壳／单测骨架）回退原槽位。 */
      var host = document.getElementById("zc-quick-topic");
      if (!host) host = document.getElementById("zc-quick");
      return host;
    }
    function zcComposerRenderQuick() {
      var host = zcComposerQuickHost();
      if (!host) return;
      zcClear(host);
      var s = ZC_COMPOSER;
      var box = zcEl("div", { class: "zc-quick", "data-zc-quick-topic-bar": "true" });
      var input = zcEl("input", {
        id: "zc-quick-title", class: "zc-quick-input", type: "text", maxlength: "200",
        "aria-label": zcComposerT("quick.aria"), placeholder: zcComposerT("quick.placeholder")
      });
      input.value = s.draft.title;
      var start = zcEl("button", { id: "zc-quick-start", class: "zc-cbtn is-sm is-primary", type: "button", text: zcComposerT("quick.start") });
      var full = zcEl("button", { id: "zc-quick-full", class: "zc-cbtn is-sm is-ghost", type: "button", text: zcComposerT("quick.full") });
      zcComposerTrack(input, "input", function () {
        s.draft.title = input.value;
        zcComposerScheduleDraftSave();
      });
      zcComposerTrack(input, "keydown", zcComposerQuickKeydown);
      zcComposerTrack(start, "click", zcComposerQuickStart);
      zcComposerTrack(full, "click", zcComposerQuickFull);
      box.appendChild(input);
      box.appendChild(start);
      box.appendChild(full);
      host.appendChild(box);
      s.quickEl = input;
      s.quickStartEl = start;
      s.quickFullEl = full;
      zcComposerSweep();
      /* 从回退槽迁进宿主时，摘掉 #zc-quick 里上一份建话题行（54-list 的宿主在首帧 ready 才建，
         首次挂载只能落回退槽；两份并存时 getElementById 会先命中旧份）。弹幕输入行不归本函数，
         只摘 .zc-quick */
      if (host.id !== "zc-quick") {
        var slot = document.getElementById("zc-quick");
        if (slot) {
          for (var qi = slot.children.length - 1; qi >= 0; qi -= 1) {
            var kid = slot.children[qi];
            if (kid.classList && kid.classList.contains("zc-quick")) slot.removeChild(kid);
          }
        }
      }
      /* 快捷弹幕行只属于 #zc-quick（58 分片自管）：本行换宿主到 #zc-quick-topic 后仍请它照常
         重画回 #zc-quick（宿主缺席时其自有守卫直接返回） */
      if (ZC.quick && typeof ZC.quick.render === "function") ZC.quick.render();
    }
    /* 快捷直接创建：标题 2–200 校验后直接提交（无确认框，照参考 submitNewIssue minimalTitleOnly） */
    function zcComposerQuickStart() {
      var s = ZC_COMPOSER;
      if (s.sending) return;
      zcComposerSyncTitle(true);
      var title = typeof s.draft.title === "string" ? s.draft.title : "";
      var trimmed = title.trim();
      /* 前置次序照参考 submitNewIssue：敏感串 → 标题长度（快捷行同样查标题，不因无正文豁免） */
      if (zcComposerSensitive(title)) {
        zcComposerToast(zcComposerT("toast.sensitive"));
        return;
      }
      if (trimmed.length < 2 || trimmed.length > ZC_COMPOSER_TITLE_MAX || zcComposerHasControl(trimmed)) {
        zcComposerToast(zcComposerT("toast.titleLength"));
        return;
      }
      /* 快捷行＝discussion 分类（服务端加 [Discussion] 标题前缀）；B5（2026-12-29 对齐参考
         submitNewIssue 的 minimalTitleOnly）：只发标题、正文恒为空串，不追加环境签名 */
      zcComposerSubmit({ kind: "topic", title: title, body: "", category: "discussion" });
    }
    function zcComposerQuickFull() {
      var s = ZC_COMPOSER;
      zcComposerSyncTitle(true);
      zcComposerOpenDrawer(null);
    }
    function zcComposerQuickKeydown(ev) {
      var e = ev || {};
      e.stopPropagation();   /* 页面内按键不出编辑器（不触发宿主聊天快捷键） */
      if (e.key === "Enter" && !zcComposerIme(e)) {
        if (e.preventDefault) e.preventDefault();
        zcComposerQuickStart();
      }
    }
    /* ---------- 编辑器核心（回帖与抽屉详情共用：页签／工具条／插图弹层／反馈条／textarea／预览）---------- */
    function zcComposerPlaceholder(issue) {
      /* 未选话题（issue===null）同留言板形态：占位也指向留言板帖（与渲染目标一路，参考同款兜底） */
      var n = issue === null ? zcComposerBoardIssue() : issue;
      var title = ZC_COMPOSER.detailTitle;
      var detail = title === "" && typeof ZC.detail === "object" && ZC.detail !== null && typeof ZC.detail.state === "function" ? ZC.detail.state() : null;
      var topic = detail && typeof detail.topic === "object" && detail.topic !== null ? detail.topic : null;
      if (title === "" && topic && typeof topic.title === "string") title = topic.title;
      if (title === "") return zcComposerT("comp.placeholderSimple", { number: n });
      if (title.length > 32) title = title.slice(0, 32);
      return zcComposerT("comp.placeholder", { number: n, title: title });
    }
    /* 工具条包裹算法（参考 applyMarkdownToolbarWrap 逐字）：选区（缺省用占位词）→ before+selected+after
       → 重选新插入内容 → 派发 input（草稿随之同步）；quote／list 只在插入点加一次前缀。 */
    function zcComposerWrap(ta, before, after, placeholder) {
      if (!ta) return;
      var value = typeof ta.value === "string" ? ta.value : "";
      var start = typeof ta.selectionStart === "number" ? ta.selectionStart : value.length;
      var end = typeof ta.selectionEnd === "number" ? ta.selectionEnd : start;
      if (start > value.length) start = value.length;
      if (end > value.length) end = value.length;
      if (end < start) end = start;
      var selected = value.slice(start, end) || placeholder;
      ta.value = value.slice(0, start) + before + selected + after + value.slice(end);
      if (ta.focus) ta.focus();
      ta.selectionStart = start + before.length;
      ta.selectionEnd = start + before.length + selected.length;
      zcComposerFireInput(ta);
    }
    function zcComposerSafeMediaUrl(url) {
      if (typeof url !== "string") return false;
      var re = /^(?:https:\/\/[^\s<>"'`]+|http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/[^\s<>"'`]+)$/i;
      return re.test(url);
    }
    /* 插入图片弹层应用：URL 安全校验（仅 HTTPS／本机回环），alt 剥 [ ] 与换行；成功以空包裹语义把
       ![alt](url) 插到光标处并选中新内容，清空两输入并关层；失败 toast（参考 insertImgInvalid）。 */
    function zcComposerApplyMediaInsert(core) {
      if (!core || !core.textarea) return;
      var url = typeof core.urlInput.value === "string" ? core.urlInput.value.trim() : "";
      if (!zcComposerSafeMediaUrl(url)) {
        zcComposerToast(zcComposerT("media.invalid"));
        return;
      }
      var alt = typeof core.altInput.value === "string" ? core.altInput.value : "";
      alt = alt.replace(/[[\]\r\n]/g, "").trim();
      zcComposerWrap(core.textarea, "", "", "![" + alt + "](" + url + ")");
      core.urlInput.value = "";
      core.altInput.value = "";
      zcComposerSetInsertOpen(core, false);
    }
    function zcComposerSetInsertOpen(core, open) {
      if (!core) return;
      core.insertOpen = open === true;
      if (core.mediaPop) core.mediaPop.hidden = !core.insertOpen;
      if (core.insertOpen && core.urlInput && core.urlInput.focus) core.urlInput.focus();
    }
    function zcComposerOpenInsertMedia() {
      var core = ZC_COMPOSER.mode === "topic" ? ZC_COMPOSER.drawerCore : ZC_COMPOSER.core;
      zcComposerSwitchMode(core, "write");
      zcComposerSetInsertOpen(core, true);
    }
    /* 页签切换（参考 switchEditorMode）：mode 归一 write；页签态／textarea／预览三同步；进预览先渲染 */
    function zcComposerSwitchMode(core, mode) {
      if (!core) return;
      core.mode = mode === "preview" ? "preview" : "write";
      var isPreview = core.mode === "preview";
      if (core.tabWrite) {
        core.tabWrite.classList.toggle("is-active", !isPreview);
        core.tabWrite.setAttribute("aria-selected", isPreview ? "false" : "true");
      }
      if (core.tabPreview) {
        core.tabPreview.classList.toggle("is-active", isPreview);
        core.tabPreview.setAttribute("aria-selected", isPreview ? "true" : "false");
      }
      if (core.textarea) core.textarea.hidden = isPreview;
      if (core.previewBox) core.previewBox.hidden = !isPreview;
      if (isPreview) zcComposerSyncPreview(core);
    }
    function zcComposerSyncPreview(core) {
      if (!core || !core.previewBox) return;
      zcClear(core.previewBox);
      var src = core.textarea && typeof core.textarea.value === "string" ? core.textarea.value : "";
      if (!src.trim()) {
        core.previewBox.appendChild(zcEl("div", { class: "zc-comp-key-hint", text: zcComposerT("comp.preview.empty") }));
        return;
      }
      var frag = ZC.markdown && typeof ZC.markdown.render === "function" ? ZC.markdown.render(src) : null;
      if (frag) core.previewBox.appendChild(frag);
      else core.previewBox.appendChild(document.createTextNode(src));
    }
    /* 构建一个编辑器核心：withGrip／withBottom 只在回帖形态为真；bodyId 两形态共用 #zc-comp-body。 */
    function zcComposerBuildCore(opts) {
      var s = ZC_COMPOSER;
      var core = { mode: "write", insertOpen: false, composing: false };
      var wrap = zcEl("div", { class: "zc-comp is-rich" });
      core.wrap = wrap;
      if (opts.withGrip) {
        var grip = zcEl("div", {
          class: "zc-comp-grip", "data-testid": "zc-comp-resize-grip", role: "separator",
          "aria-orientation": "horizontal", tabindex: "0",
          "aria-label": zcComposerT("comp.resize.aria"), title: zcComposerT("comp.resize.aria")
        });
        grip.appendChild(zcIcon("resize-dots", "zc-comp-grip-dots", "⋮"));
        zcComposerTrack(grip, "mousedown", zcComposerGripDown);
        zcComposerTrack(grip, "dblclick", zcComposerGripReset);
        zcComposerTrack(grip, "keydown", zcComposerGripKeydown);
        wrap.appendChild(grip);
        core.grip = grip;
        s.gripEl = grip;
      }
      var top = zcEl("div", { class: "zc-comp-top" });
      var tabs = zcEl("div", { class: "zc-comp-tabs", role: "tablist" });
      var tabWrite = zcEl("button", {
        class: "zc-comp-tab is-active", type: "button", role: "tab",
        "data-comp-mode": "write", "aria-selected": "true", text: zcComposerT("comp.tab.write")
      });
      var tabPreview = zcEl("button", {
        class: "zc-comp-tab", type: "button", role: "tab",
        "data-comp-mode": "preview", "aria-selected": "false", text: zcComposerT("comp.tab.preview")
      });
      zcComposerTrack(tabWrite, "click", function () { zcComposerSwitchMode(core, "write"); });
      zcComposerTrack(tabPreview, "click", function () { zcComposerSwitchMode(core, "preview"); });
      tabs.appendChild(tabWrite);
      tabs.appendChild(tabPreview);
      core.tabWrite = tabWrite;
      core.tabPreview = tabPreview;
      var toolbar = zcEl("div", { class: "zc-comp-toolbar", role: "toolbar", "aria-label": zcComposerT("toolbar.label") });
      var tools = [
        { action: "tb-bold", icon: "bold", label: "tool.bold", run: function () { zcComposerWrap(core.textarea, "**", "**", "bold"); } },
        { action: "tb-italic", icon: "italic", label: "tool.italic", run: function () { zcComposerWrap(core.textarea, "*", "*", "italic"); } },
        {
          action: "tb-code", icon: "code", label: "tool.code", run: function () {
            var ta = core.textarea;
            var value = ta && typeof ta.value === "string" ? ta.value : "";
            var start = ta && typeof ta.selectionStart === "number" ? ta.selectionStart : 0;
            var end = ta && typeof ta.selectionEnd === "number" ? ta.selectionEnd : 0;
            if (value.slice(Math.min(start, end), Math.max(start, end)).indexOf("\n") >= 0) {
              zcComposerWrap(ta, "```\n", "\n```", "");
            } else {
              zcComposerWrap(ta, "`", "`", "code");
            }
          }
        },
        { action: "tb-quote", icon: "quote", label: "tool.quote", run: function () { zcComposerWrap(core.textarea, "> ", "", "quote"); } },
        { action: "tb-list", icon: "list", label: "tool.list", run: function () { zcComposerWrap(core.textarea, "- ", "", "item"); } },
        {
          action: "toggle-insert-media", icon: "image", label: "tool.image", run: function () {
            zcComposerSwitchMode(core, "write");
            zcComposerSetInsertOpen(core, !core.insertOpen);
          }
        }
      ];
      tools.forEach(function (tool) {
        var btn = zcEl("button", {
          class: "zc-comp-tool", type: "button", "data-action": tool.action,
          "aria-label": zcComposerT(tool.label), title: zcComposerT(tool.label)
        });
        btn.appendChild(zcIcon(tool.icon, "zc-comp-tool-ico", "·"));
        zcComposerTrack(btn, "click", function () {
          zcComposerSwitchMode(core, "write");
          tool.run();
        });
        toolbar.appendChild(btn);
      });
      core.toolButtons = tools;
      if (opts.withGrip) {
        var expand = zcEl("button", {
          class: "zc-comp-tool zc-comp-expand", type: "button", "data-action": "toggle-composer-expand",
          "data-testid": "zc-comp-expand-toggle", "aria-pressed": "false",
          "aria-label": zcComposerT("comp.expand.aria"), title: zcComposerT("comp.expand.aria")
        });
        var expandSlot = zcEl("span", { class: "zc-comp-expand-slot" });
        expandSlot.appendChild(zcIcon("expand-diag", "zc-comp-tool-ico", "⤢"));
        expand.appendChild(expandSlot);
        zcComposerTrack(expand, "click", function () { zcComposerToggleExpand(core); });
        toolbar.appendChild(expand);
        core.expandBtn = expand;
        core.expandSlot = expandSlot;
      }
      top.appendChild(tabs);
      top.appendChild(toolbar);
      wrap.appendChild(top);
      core.top = top;
      /* Esc 层级关闭（参考 §5.3：插图弹层是编辑器内最高优先级；抽屉的 Esc 在抽屉盒上处理） */
      zcComposerTrack(wrap, "keydown", function (ev) {
        if (ev && ev.key === "Escape" && core.insertOpen) {
          if (ev.preventDefault) ev.preventDefault();
          zcComposerSetInsertOpen(core, false);
        }
      });
      /* 插入图片弹层（流内，hidden 切换）＋隐藏 file input */
      var pop = zcEl("div", { class: "zc-comp-media-pop", "data-zc-insert-media-pop": "true", hidden: true });
      var pick = zcEl("button", { class: "zc-cbtn is-sm", type: "button", "data-action": "pick-local-image" });
      pick.appendChild(zcIcon("image", "zc-comp-tool-ico", "·"));
      pick.appendChild(document.createTextNode(zcComposerT("media.pick")));
      var file = zcEl("input", { class: "zc-comp-upload-file", "data-zc-image-file-input": "true", type: "file", accept: "image/png,image/jpeg,image/gif,image/webp", multiple: true });
      zcComposerTrack(pick, "click", function () { if (typeof file.click === "function") file.click(); });
      zcComposerTrack(file, "change", function () {
        if (ZC.upload && typeof ZC.upload.ingestFiles === "function") {
          ZC.upload.ingestFiles(file.files);
        }
        file.value = "";   /* 允许再次选择同一文件（真 DOM 的 change 不重触发同路径） */
      });
      pop.appendChild(pick);
      pop.appendChild(file);
      pop.appendChild(zcEl("span", { class: "zc-comp-upload-divider" }));
      var urlInput = zcEl("input", { class: "zc-comp-media-input", type: "text", "data-field": "insert-media-url", placeholder: zcComposerT("media.urlPh") });
      zcComposerTrack(urlInput, "keydown", function (ev) {
        ev.stopPropagation();
        if (ev && ev.key === "Enter" && !zcComposerIme(ev)) {
          if (ev.preventDefault) ev.preventDefault();
          zcComposerApplyMediaInsert(core);
        }
      });
      var altInput = zcEl("input", { class: "zc-comp-media-input zc-comp-media-alt", type: "text", "data-field": "insert-media-alt", placeholder: zcComposerT("media.altPh") });
      zcComposerTrack(altInput, "keydown", function (ev) {
        ev.stopPropagation();
        /* IME 确认键只拦默认（不提交），非合成 Enter 也不提交（应用只经「插入」钮或 URL 框回车） */
        if (ev && ev.key === "Enter" && ev.preventDefault) ev.preventDefault();
      });
      var apply = zcEl("button", { class: "zc-cbtn is-sm is-primary", type: "button", "data-action": "apply-insert-media", text: zcComposerT("media.apply") });
      zcComposerTrack(apply, "click", function () { zcComposerApplyMediaInsert(core); });
      var popClose = zcEl("button", { class: "zc-cbtn is-ghost", type: "button", "aria-label": zcComposerT("media.close"), title: zcComposerT("media.close") });
      popClose.appendChild(zcIcon("close", "zc-comp-tool-ico", "×"));
      zcComposerTrack(popClose, "click", function () { zcComposerSetInsertOpen(core, false); });
      pop.appendChild(urlInput);
      pop.appendChild(altInput);
      pop.appendChild(apply);
      pop.appendChild(popClose);
      wrap.appendChild(pop);
      core.mediaPop = pop;
      core.urlInput = urlInput;
      core.altInput = altInput;
      core.fileInput = file;
      /* 上传反馈条（流内，hidden；内容与按钮显隐由 63-upload 经 ZC.composer.feedback 驱动） */
      var bar = zcEl("div", { class: "zc-comp-upload-bar", "data-zc-upload-feedback": "true", hidden: true });
      var barText = zcEl("span", { class: "zc-comp-upload-text", "data-zc-upload-feedback-text": "true" });
      var barOps = zcEl("span", { class: "zc-comp-bottom-right" });
      var barConnect = zcEl("button", { class: "zc-cbtn is-sm is-primary", type: "button", "data-action": "upload-connect-github", hidden: true });
      barConnect.appendChild(zcIcon("key", "zc-comp-tool-ico", "·"));
      barConnect.appendChild(document.createTextNode(zcComposerT("connect.button")));
      zcComposerTrack(barConnect, "click", function () { zcComposerConnect(null); });
      var barFallback = zcEl("button", { class: "zc-cbtn is-sm is-ghost", type: "button", "data-action": "upload-open-url-fallback", hidden: true });
      barFallback.appendChild(zcIcon("image", "zc-comp-tool-ico", "·"));
      barFallback.appendChild(document.createTextNode(zcComposerT("media.fallback")));
      zcComposerTrack(barFallback, "click", function () { zcComposerOpenInsertMedia(); });
      var barConfig = zcEl("button", { class: "zc-cbtn is-sm", type: "button", "data-action": "upload-configure", hidden: true });
      barConfig.appendChild(document.createTextNode(zcComposerT("media.configure")));
      zcComposerTrack(barConfig, "click", function () { if (ZC.upload && typeof ZC.upload.openConfig === "function") ZC.upload.openConfig(); });
      var barClose = zcEl("button", { class: "zc-cbtn is-ghost", type: "button", "data-action": "dismiss-upload-feedback", "aria-label": zcComposerT("media.close"), title: zcComposerT("media.close"), hidden: true });
      barClose.appendChild(zcIcon("close", "zc-comp-tool-ico", "×"));
      zcComposerTrack(barClose, "click", function () { if (ZC.upload && typeof ZC.upload.dismissFeedback === "function") ZC.upload.dismissFeedback(); });
      barOps.appendChild(barConnect);
      barOps.appendChild(barFallback);
      barOps.appendChild(barConfig);
      barOps.appendChild(barClose);
      bar.appendChild(barText);
      bar.appendChild(barOps);
      wrap.appendChild(bar);
      core.uploadBar = bar;
      core.uploadText = barText;
      core.uploadConnect = barConnect;
      core.uploadFallback = barFallback;
      core.uploadConfig = barConfig;
      core.uploadClose = barClose;
      /* textarea（rows=3；回帖 4000、抽屉正文 15000——参考 MAX_ISSUE_BODY_LEN 同口径）与预览框 */
      var ta = zcEl("textarea", {
        id: opts.bodyId, class: "zc-comp-editor", rows: "3",
        maxlength: String(opts.bodyMax === ZC_COMPOSER_ISSUE_BODY_MAX ? ZC_COMPOSER_ISSUE_BODY_MAX : ZC_COMPOSER_BODY_MAX),
        "aria-label": zcComposerT("comp.input.aria")
      });
      if (opts.thread !== null && opts.thread !== undefined) ta.setAttribute("data-composer-thread", String(opts.thread));
      ta.setAttribute("placeholder", typeof opts.placeholder === "string" ? opts.placeholder : "");
      ta.value = s.draft.body;
      zcComposerTrack(ta, "input", function () {
        s.draft.body = ta.value;
        zcComposerScheduleDraftSave();
        if (core.mode === "preview") zcComposerSyncPreview(core);
      });
      zcComposerTrack(ta, "keydown", function (ev) { zcComposerEditorKeydown(ev, core); });
      zcComposerTrack(ta, "compositionstart", function () { core.composing = true; });
      zcComposerTrack(ta, "compositionend", function () { core.composing = false; });
      wrap.appendChild(ta);
      core.textarea = ta;
      var preview = zcEl("div", { class: "zc-comp-preview", "data-zc-composer-preview": "true", hidden: true });
      wrap.appendChild(preview);
      core.previewBox = preview;
      if (opts.withBottom) {
        var bottom = zcEl("div", { class: "zc-comp-bottom" });
        var left = zcEl("div", { class: "zc-comp-bottom-left" });
        var isPr = opts.kind === "pull";
        var pill = zcEl("button", { class: "zc-comp-target-pill", type: "button", "data-action": "scroll-to-op" });
        pill.appendChild(zcIcon(isPr ? "pr-open" : "issue-open", "zc-tone-" + (isPr ? "violet" : "emerald") + " zc-comp-pill-ico", "◎"));
        pill.appendChild(document.createTextNode(zcComposerT(isPr ? "comp.reply.targetPr" : "comp.reply.target", { number: opts.thread })));
        zcComposerTrack(pill, "click", function () {
          var detail = document.getElementById("zc-detail");
          if (detail) detail.scrollTop = 0;
        });
        var hint = zcEl("span", { class: "zc-comp-key-hint", text: zcComposerT("comp.key.hint") });
        left.appendChild(pill);
        left.appendChild(hint);
        var right = zcEl("div", { class: "zc-comp-bottom-right" });
        var mini = zcEl("button", { id: "zc-comp-connect-mini", class: "zc-cbtn is-sm", type: "button", "data-action": "quick-github-auth", hidden: true });
        mini.appendChild(zcIcon("key", "zc-comp-tool-ico", "·"));
        mini.appendChild(document.createTextNode(zcComposerT("btn.connectMini")));
        zcComposerTrack(mini, "click", function () { zcComposerConnect(null); });
        var publish = zcEl("button", { id: "zc-comp-publish", class: "zc-cbtn is-sm is-primary", type: "button", "data-action": "submit-post" });
        publish.appendChild(zcIcon("send", "zc-comp-tool-ico", "⤴"));
        var publishText = zcEl("span", { class: "zc-comp-publish-text", text: zcComposerT("btn.send") });
        publish.appendChild(publishText);
        zcComposerTrack(publish, "click", zcComposerPublishFromEditor);
        var openBtn = zcEl("button", { id: "zc-comp-open", class: "zc-cbtn is-sm", type: "button", "data-action": "open-active-thread" });
        openBtn.appendChild(zcIcon("external", "zc-comp-tool-ico", "⧉"));
        openBtn.appendChild(document.createTextNode(zcComposerT("btn.openOriginal")));
        zcComposerTrack(openBtn, "click", zcComposerOpenActiveThread);
        right.appendChild(mini);
        right.appendChild(publish);
        right.appendChild(openBtn);
        bottom.appendChild(left);
        bottom.appendChild(right);
        wrap.appendChild(bottom);
        core.publishBtn = publish;
        core.publishText = publishText;
        core.miniConnect = mini;
        s.publishEl = publish;
        s.miniConnectEl = mini;
      }
      return core;
    }
    /* 编辑器按键：一律不冒泡；Enter（非 Shift、非 IME）＝直接发送（无确认框，照参考）；抽屉正文
       Enter 换行；IME 合成中的 Enter 交还输入法。 */
    function zcComposerEditorKeydown(ev, core) {
      var e = ev || {};
      e.stopPropagation();
      if (e.key !== "Enter") return;
      if (core !== ZC_COMPOSER.core) return;   /* 抽屉正文：Enter 换行（缺省行为） */
      if (ZC_COMPOSER.composing || core.composing || zcComposerIme(e)) return;
      if (!e.shiftKey) {
        if (e.preventDefault) e.preventDefault();
        zcComposerPublishFromEditor();
      }
      /* Shift+Enter：换行（缺省行为） */
    }
    /* ---------- 拖高手柄（参考 §5.7：指针/鼠标双通道、动态上限、键盘、复位）---------- */
    function zcComposerDynamicMax() {
      var s = ZC_COMPOSER;
      var base = 0;
      var form = s.core && s.core.wrap;
      if (form && typeof form.closest === "function") {
        var col = form.closest("#zc-detail");
        if (col && typeof col.clientHeight === "number" && col.clientHeight > 0) base = col.clientHeight;
      }
      /* 我们的 #zc-composer 槽位与 #zc-hub 平级（W2 用栅格钉到右列），closest 摸不到详情列——
         退而按 id 找右列容器量高度（参考取 .ag-cl-hub-right 的等价物） */
      if (!base && typeof document !== "undefined" && document.getElementById) {
        var hub = document.getElementById("zc-detail");
        if (hub && typeof hub.clientHeight === "number" && hub.clientHeight > 0) base = hub.clientHeight;
      }
      if (!base && typeof window !== "undefined" && typeof window.innerHeight === "number" && window.innerHeight > 0) base = window.innerHeight;
      if (!base) base = 720;
      return Math.max(160, Math.min(520, Math.floor(base * 0.65)));
    }
    function zcComposerClampHeight(h) {
      return Math.max(ZC_COMPOSER_MIN_HEIGHT, Math.min(ZC_COMPOSER_DYNAMIC_MAX(), h));
    }
    /* 动态上限惰性包装（便于测试桩改写容器几何） */
    function ZC_COMPOSER_DYNAMIC_MAX() {
      return Math.min(ZC_COMPOSER_MAX_HEIGHT, zcComposerDynamicMax());
    }
    function zcComposerApplyHeight() {
      var s = ZC_COMPOSER;
      var core = s.core;
      if (!core || !core.textarea) return;
      var h = s.height;
      if (core.textarea.style && core.textarea.style.setProperty) {
        core.textarea.style.setProperty("height", h + "px");
        core.textarea.style.setProperty("min-height", ZC_COMPOSER_MIN_HEIGHT + "px");
        core.textarea.style.setProperty("max-height", ZC_COMPOSER_MAX_HEIGHT + "px");
      }
      if (core.previewBox && core.previewBox.style && core.previewBox.style.setProperty) {
        core.previewBox.style.setProperty("min-height", h + "px");
        core.previewBox.style.setProperty("max-height", Math.max(180, h) + "px");
        core.previewBox.style.setProperty("overflow-y", "auto");
      }
      if (core.expandBtn) {
        var expanded = s.expanded === true;
        core.expandBtn.setAttribute("aria-pressed", expanded ? "true" : "false");
        var label = zcComposerT(expanded ? "comp.restore.aria" : "comp.expand.aria");
        core.expandBtn.setAttribute("aria-label", label);
        core.expandBtn.setAttribute("title", label);
        core.expandBtn.classList.toggle("is-expanded", expanded);
        if (core.expandSlot) {
          zcClear(core.expandSlot);
          core.expandSlot.appendChild(zcIcon(expanded ? "collapse-diag" : "expand-diag", "zc-comp-tool-ico", "⤢"));
        }
      }
    }
    function zcComposerSetHeight(h) {
      var s = ZC_COMPOSER;
      s.height = zcComposerClampHeight(h);
      s.expanded = s.height >= Math.min(180, ZC_COMPOSER_EXPANDED_HEIGHT - 12);
      zcComposerApplyHeight();
    }
    function zcComposerGripDown(ev) {
      var s = ZC_COMPOSER;
      if (!s.core) return;
      if (ev && ev.button !== undefined && ev.button !== 0) return;
      if (ev && ev.preventDefault) ev.preventDefault();
      s.dragging = true;
      s.dragStartY = typeof ev.clientY === "number" ? ev.clientY : 0;
      s.dragStartH = s.height;
      if (s.core.wrap && s.core.wrap.classList) s.core.wrap.classList.add("is-resizing");
      if (document.body && document.body.classList) document.body.classList.add("zc-comp-resizing-global");
      if (ev && ev.target && typeof ev.target.setPointerCapture === "function" && typeof ev.pointerId === "number") {
        try { ev.target.setPointerCapture(ev.pointerId); } catch (e) { /* 捕获失败不阻断拖拽 */ }
      }
    }
    function zcComposerGripMove(ev) {
      var s = ZC_COMPOSER;
      if (!s.dragging) return;
      var y = ev && typeof ev.clientY === "number" ? ev.clientY : s.dragStartY;
      zcComposerSetHeight(s.dragStartH + (s.dragStartY - y));
    }
    function zcComposerGripUp() {
      var s = ZC_COMPOSER;
      if (!s.dragging) return;
      s.dragging = false;
      if (s.core && s.core.wrap && s.core.wrap.classList) s.core.wrap.classList.remove("is-resizing");
      if (document.body && document.body.classList) document.body.classList.remove("zc-comp-resizing-global");
    }
    function zcComposerGripReset() {
      ZC_COMPOSER.expanded = false;
      zcComposerSetHeight(ZC_COMPOSER_DEFAULT_HEIGHT);
    }
    function zcComposerGripKeydown(ev) {
      var e = ev || {};
      e.stopPropagation();
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        if (e.preventDefault) e.preventDefault();
        zcComposerSetHeight(ZC_COMPOSER.height + (e.key === "ArrowUp" ? 24 : -24));
      } else if (e.key === "Home" || e.key === "Enter") {
        if (e.preventDefault) e.preventDefault();
        zcComposerGripReset();
      }
    }
    function zcComposerToggleExpand(core) {
      var s = ZC_COMPOSER;
      if (s.expanded) zcComposerSetHeight(ZC_COMPOSER_DEFAULT_HEIGHT);
      else zcComposerSetHeight(Math.min(ZC_COMPOSER_EXPANDED_HEIGHT, zcComposerDynamicMax()));
      if (core && core.textarea && core.textarea.focus) core.textarea.focus();
    }
    /* ---------- 回帖编辑器渲染（#zc-composer）---------- */
    function zcComposerThreadKind() {
      var detail = typeof ZC.detail === "object" && ZC.detail !== null && typeof ZC.detail.state === "function" ? ZC.detail.state() : null;
      var topic = detail && typeof detail.topic === "object" && detail.topic !== null ? detail.topic : null;
      return topic && topic.kind === "pull" ? "pull" : "issue";
    }
    /* 留言板帖号（C32）：未选话题时回复编辑器的缺省目标。ZC.quick.state().issue 优先（quick 模块
       挂载早于首个快照时缺席），形状不合法一律回常量 1102。 */
    function zcComposerBoardIssue() {
      var st = ZC.quick && typeof ZC.quick.state === "function" ? ZC.quick.state() : null;
      var n = st && typeof st.issue === "number" && isFinite(st.issue) && st.issue > 0 && st.issue % 1 === 0 ? st.issue : ZC_COMPOSER_BOARD_ISSUE;
      return n;
    }
    function zcComposerRenderComposer() {
      var host = document.getElementById("zc-composer");
      if (!host) return;
      zcClear(host);
      var s = ZC_COMPOSER;
      s.publishEl = null; s.miniConnectEl = null; s.core = null; s.drawerCore = null;
      s.dTitleEl = null; s.dEnvEl = null; s.dPublishEl = null; s.dPublishText = null; s.dCatEl = null; s.gripEl = null;
      if (s.mode !== "topic") {
        /* 未选话题也恒渲染编辑器（参考 buildThreadComposer 的 ISSUE_NUMBER 兜底）：目标缺省留言板帖 */
        var issue = zcComposerIssue();
        var target = issue !== null ? issue : zcComposerBoardIssue();
        if (s.editing) {
          /* T072 编辑模式横幅：明示当前在改一条已发布的评论，可显式退出（退出恢复回复草稿） */
          var banner = zcEl("div", { id: "zc-comp-editbanner", class: "zc-comp-editbanner" });
          banner.appendChild(zcEl("span", { class: "zc-comp-editbanner-text", text: zcComposerT("edit.banner") }));
          var exit = zcEl("button", { id: "zc-comp-edit-exit", class: "zc-cbtn is-sm is-ghost zc-comp-exit", type: "button", text: zcComposerT("edit.exit") });
          zcComposerTrack(exit, "click", zcComposerExitEdit);
          host.appendChild(banner);
          banner.appendChild(exit);
        }
        var core = zcComposerBuildCore({
          bodyId: "zc-comp-body", thread: target, kind: zcComposerThreadKind(),
          placeholder: zcComposerPlaceholder(target), withGrip: true, withBottom: true, bodyMax: ZC_COMPOSER_BODY_MAX
        });
        s.core = core;
        host.appendChild(core.wrap);
        zcComposerSetHeight(s.height);
        zcComposerSyncMiniConnect();
        core.textarea.value = s.draft.body;
      } else {
        zcComposerRenderDrawer(host);
      }
      /* 内联授权条：回复形态在 #zc-composer 顶部（编辑器上方）；抽屉形态在表单之后、底栏之前
         （参考 buildNewIssueDrawer 的 authBarHost 同位） */
      if (s.authShow) {
        var bar = zcComposerBuildAuthBar();
        var drawerFooter = s.mode === "topic" ? host.querySelector(".zc-drawer-footer") : null;
        if (drawerFooter && drawerFooter.parentNode) drawerFooter.parentNode.insertBefore(bar, drawerFooter);
        else host.insertBefore(bar, host.firstChild);
      }
      zcComposerApplySending();
      zcComposerSweep();
      /* 上传反馈条／配置面板在重渲染后被摘走：通知 upload 模块按其状态补挂（零请求） */
      if (ZC.upload && typeof ZC.upload.reattach === "function") ZC.upload.reattach();
    }
    function zcComposerSyncMiniConnect() {
      var s = ZC_COMPOSER;
      if (!s.miniConnectEl) return;
      /* 身份未落地（communityIdentity 还没有首个快照）不显示，避免对已连接用户闪现（参考同款：未知即藏） */
      var identityKnown = ZC_STATE.communityIdentity !== undefined;
      var guest = zcComposerIdentityKey() === "guest";
      s.miniConnectEl.hidden = !(identityKnown && guest && !s.authShow);
    }
    function zcComposerOpenActiveThread() {
      var issue = zcComposerIssue();
      if (issue === null) return;
      var url = ZC_COMPOSER_ISSUES_URL + "/" + issue;
      if (!zcComposerFallbackUrlOk(url)) return;
      zcComposerOpenExternal(url);
    }
    /* ---------- 新话题抽屉（.zc-drawer；打开时 #zc-app 置 data-zc-mode="new-issue"）---------- */
    function zcComposerSetAppMode(on) {
      var app = document.getElementById("zc-app");
      if (!app) return;
      if (on) app.setAttribute("data-zc-mode", "new-issue");
      else app.removeAttribute("data-zc-mode");
    }
    function zcComposerOpenDrawer(prefillTitle) {
      var s = ZC_COMPOSER;
      if (s.editing) return false;   /* T072：编辑评论时不打断 */
      if (typeof prefillTitle === "string" && prefillTitle.trim() !== "") s.draft.title = prefillTitle;
      var oldKey = zcComposerDraftKey();
      s.mode = "topic";
      /* 分类不复位（参考 issueForm.category 只在发布成功后回到 feedback）：保留上次选择 */
      zcComposerSetAppMode(true);
      zcComposerRenderComposer();
      if (oldKey !== "new") {
        /* 从回复面切进抽屉：旧帖草稿先落盘，再按 new 键回载话题草稿 */
        zcComposerCancelDraftTimer();
        zcComposerPersistKey(oldKey);
        zcComposerLoadDraft();
      } else if (s.draft.title !== "" || s.draft.body !== "") {
        /* 内存即 new 键草稿（含快捷行刚输入的标题），不回载旧盘内容 */
        zcComposerScheduleDraftSave();
      } else {
        zcComposerLoadDraft();
      }
      if (s.dTitleEl && s.dTitleEl.focus) s.dTitleEl.focus();
      return true;
    }
    function zcComposerCloseDrawer(skipResync) {
      var s = ZC_COMPOSER;
      if (s.mode !== "topic") return;
      /* skipResync＝发布成功结算路径：草稿刚被清空，不能再从仍在场的抽屉 DOM 把旧稿同步回来
         （否则清掉的草稿复活、还会按 new 键重写回盘）。用户手关（返回钮／Esc／再点新话题）照旧同步。 */
      if (skipResync !== true) {
        zcComposerSyncTitle(false);
        zcComposerSyncBody();
      }
      var issue = zcComposerIssue();
      s.mode = "reply";   /* 回复编辑器恒在（未选话题＝留言板形态），关抽屉必回回复面 */
      s.envChecked = true;   /* 环境签名开关只属于话题面：离开抽屉即复位为缺省（勾选，参考同款） */
      zcComposerCancelDraftTimer();
      if (skipResync !== true && (s.draft.title !== "" || s.draft.body !== "")) zcComposerPersistKey("new");   /* 话题草稿（new 键）先落盘 */
      zcComposerSetAppMode(false);
      zcComposerRenderComposer();
      if (issue) zcComposerLoadDraft();   /* 回到回复面：按原帖键载回回复草稿 */
    }
    function zcComposerRenderDrawer(host) {
      var s = ZC_COMPOSER;
      var box = zcEl("div", { id: "zc-comp-drawer", class: "zc-drawer", "data-zc-new-issue-form": "true" });
      var head = zcEl("div", { class: "zc-drawer-head" });
      var title = zcEl("span", { class: "zc-drawer-title" });
      title.appendChild(zcIcon("issue-open", "zc-tone-emerald", "◎"));
      title.appendChild(document.createTextNode(zcComposerT("drawer.title")));
      var back = zcEl("button", { id: "zc-comp-close", class: "zc-cbtn is-ghost", type: "button", "data-action": "cancel-drawer" });
      back.appendChild(zcIcon("chevron-left", "zc-comp-tool-ico", "‹"));
      back.appendChild(document.createTextNode(zcComposerT("drawer.back")));
      zcComposerTrack(back, "click", zcComposerCloseDrawer);
      head.appendChild(title);
      head.appendChild(back);
      box.appendChild(head);
      var body = zcEl("div", { class: "zc-drawer-body" });
      body.appendChild(zcEl("div", { class: "zc-drawer-sub", text: zcComposerT("drawer.sub") }));
      /* 分类（参考三分类 feedback／feature／bug）：切分类只记状态（issueForm.category 同款），
         不改草稿、不套模板；选项 title 带参考的说明文案 */
      var catField = zcEl("div", { class: "zc-comp-field" });
      catField.appendChild(zcEl("label", { class: "zc-comp-field-label", "for": "zc-comp-category", text: zcComposerT("drawer.category") }));
      var select = zcEl("select", { id: "zc-comp-category", class: "zc-comp-select", "aria-label": zcComposerT("drawer.categoryAria") });
      ZC_COMPOSER_TEMPLATES.forEach(function (cat) {
        var opt = zcEl("option", { value: cat, text: zcComposerT("cat." + cat) });
        opt.setAttribute("title", zcComposerT("cat." + cat + "Desc"));
        select.appendChild(opt);
      });
      if (ZC_COMPOSER_TEMPLATES.indexOf(s.dCat) < 0) s.dCat = "feedback";
      select.value = s.dCat;
      zcComposerTrack(select, "change", function () {
        /* 只记状态：正文与标题一字不动（参考 renderCatDropdown 的 onPick 同款） */
        s.dCat = ZC_COMPOSER_TEMPLATES.indexOf(select.value) >= 0 ? select.value : "feedback";
      });
      catField.appendChild(select);
      body.appendChild(catField);
      /* 标题 */
      var titleField = zcEl("div", { class: "zc-comp-field" });
      titleField.appendChild(zcEl("label", { class: "zc-comp-field-label", "for": "zc-comp-title", text: zcComposerT("drawer.fieldTitle") }));
      var titleInput = zcEl("input", {
        id: "zc-comp-title", class: "zc-comp-drawer-title-input", type: "text", maxlength: "200",
        "data-field": "issue-title", placeholder: zcComposerT("drawer.titlePh")
      });
      titleInput.value = s.draft.title;
      zcComposerTrack(titleInput, "input", function () {
        s.draft.title = titleInput.value;
        zcComposerScheduleDraftSave();
      });
      zcComposerTrack(titleInput, "keydown", function (ev) { if (ev) ev.stopPropagation(); });
      titleField.appendChild(titleInput);
      body.appendChild(titleField);
      s.dTitleEl = titleInput;
      s.dCatEl = select;
      /* 详情编辑区（同款页签／工具条／textarea） */
      var bodyField = zcEl("div", { class: "zc-comp-field" });
      bodyField.appendChild(zcEl("div", { class: "zc-comp-field-label", text: zcComposerT("drawer.fieldBody") }));
      var core = zcComposerBuildCore({
        bodyId: "zc-comp-body", thread: null, kind: "issue", bodyMax: ZC_COMPOSER_ISSUE_BODY_MAX,
        placeholder: zcComposerT("drawer.bodyPh"), withGrip: false, withBottom: false
      });
      core.textarea.setAttribute("data-field", "issue-body");
      core.textarea.setAttribute("placeholder", zcComposerT("drawer.bodyPh"));
      s.drawerCore = core;
      bodyField.appendChild(core.wrap);
      body.appendChild(bodyField);
      /* 环境信息开关＋预览小字（系统 版本 · ZCode 版本 · Plugin 版本；勾选只是开关，不动正文）。
         系统版本是异步探的：抽屉打开时探一次，探明后就地刷新预览小字。 */
      var envRow = zcEl("div", { class: "zc-comp-check-row" });
      var envLabel = zcEl("label", { class: "zc-comp-check-label", id: "zc-comp-env-row", title: zcComposerT("env.title") });
      var envCheck = zcEl("input", { id: "zc-comp-env", type: "checkbox" });
      envCheck.checked = s.envChecked !== false;
      zcComposerTrack(envCheck, "change", zcComposerEnvToggled);
      envLabel.appendChild(envCheck);
      envLabel.appendChild(document.createTextNode(zcComposerT("env.append")));
      envRow.appendChild(envLabel);
      var envPreview = zcEl("span", { class: "zc-comp-env-preview", text: zcComposerEnvLabel() });
      envRow.appendChild(envPreview);
      s.dEnvPreviewEl = envPreview;
      zcComposerEnvProbe();
      body.appendChild(envRow);
      s.dEnvEl = envCheck;
      box.appendChild(body);
      /* 底部：立即发布（主，无确认框）＋在浏览器预填打开 */
      var footer = zcEl("div", { class: "zc-drawer-footer" });
      var ops = zcEl("div", { class: "zc-drawer-footer-ops" });
      var publish = zcEl("button", { id: "zc-comp-publish", class: "zc-cbtn is-sm is-primary", type: "button", "data-action": "submit-new-issue" });
      publish.appendChild(zcIcon("send", "zc-comp-tool-ico", "⤴"));
      var publishText = zcEl("span", { class: "zc-comp-publish-text", text: zcComposerT("drawer.publish") });
      publish.appendChild(publishText);
      s.dPublishText = publishText;
      zcComposerTrack(publish, "click", zcComposerPublishDrawer);
      var webBtn = zcEl("button", { id: "zc-comp-prefill", class: "zc-cbtn is-sm", type: "button", "data-action": "open-new-issue-web" });
      webBtn.appendChild(zcIcon("external", "zc-comp-tool-ico", "⧉"));
      webBtn.appendChild(document.createTextNode(zcComposerT("drawer.prefill")));
      zcComposerTrack(webBtn, "click", zcComposerDrawerPrefill);
      ops.appendChild(publish);
      ops.appendChild(webBtn);
      footer.appendChild(ops);
      box.appendChild(footer);
      s.dPublishEl = publish;
      host.appendChild(box);
      zcComposerTrack(box, "keydown", function (ev) {
        /* Esc 关抽屉（参考右侧抽屉同级行为）；其余按键只截停冒泡 */
        if (ev && ev.key === "Escape") { zcComposerCloseDrawer(); return; }
      });
    }
    function zcComposerReflectDrawer() {
      var s = ZC_COMPOSER;
      if (s.dTitleEl) s.dTitleEl.value = s.draft.title;
      if (s.drawerCore && s.drawerCore.textarea) s.drawerCore.textarea.value = s.draft.body;
    }
    function zcComposerDrawerPrefill() {
      var s = ZC_COMPOSER;
      zcComposerSyncTitle(false);
      zcComposerSyncBody();
      zcComposerConnectFallback({ kind: "topic", title: s.draft.title, body: zcComposerTopicWebBody(s.draft.body) });
    }
    function zcComposerPublishDrawer() {
      var s = ZC_COMPOSER;
      if (s.sending || s.mode !== "topic") return;
      zcComposerSyncTitle(false);
      zcComposerSyncBody();
      var title = typeof s.draft.title === "string" ? s.draft.title : "";
      var trimmed = title.trim();
      var body = typeof s.draft.body === "string" ? s.draft.body : "";
      /* 前置次序照参考 submitNewIssue：敏感串 → 标题长度 → 正文长度。正文可留空（仅凭标题创建），
         非空但 <3 或 >15000 一律 toastIssueInvalidBody 口径 */
      if (zcComposerSensitive(body) || zcComposerSensitive(title)) {
        zcComposerToast(zcComposerT("toast.sensitive"));
        return;
      }
      if (trimmed.length < 2 || trimmed.length > ZC_COMPOSER_TITLE_MAX || zcComposerHasControl(trimmed)) {
        zcComposerToast(zcComposerT("toast.titleLength"));
        return;
      }
      if (body !== "" && (body.length < 3 || body.length > ZC_COMPOSER_ISSUE_BODY_MAX || body.indexOf("\u0000") >= 0)) {
        zcComposerToast(zcComposerT("toast.issueBody"));
        return;
      }
      zcComposerSubmitTopic(title, zcComposerTopicBody(body), s.dCat);
    }
    /* ---------- 环境信息（2026-12-28 用户定口径：「附加环境信息」缺省勾选，自动携带系统及系统版本、
       ZCode 版本、当前插件版本）----------
       勾选框只是开关：编辑器里的正文从不被改写；发布时才把环境信息追加到载荷正文末尾（空正文＝只有
       环境行），「在浏览器预填打开」同理追加一行斜体环境行。式样沿用参考项目的签名结构（HTML 注释头
       给机器读＋一行斜体给人读；参考 buildSanitizedEnvSignature／appendEnvSignatureIfMissing）。
       数据来源全在页面自身，零新增工具调用，不读路径／语言／用户名：
       - 插件版本：community_ready 回执的 version（90-boot 存 ZC_STATE.pluginVersion）；
       - ZCode 版本：宿主给沙箱页的 navigator.userAgent 里的「ZCode/x.y.z」；
       - 系统及系统版本：族名取 navigator.userAgentData.platform｜navigator.platform（参考
         detectRuntimePlatform 口径），版本取 userAgentData.getHighEntropyValues 的 platformVersion
         （异步：抽屉打开时探一次，结果存 ZC_STATE.envOsVersion，探明后就地刷新预览小字）；Windows 的
         platformVersion 主版本 13＝Windows 11、≤10＝Windows 10（不显示其数字，那不是真实版本号）；
         探不到版本只给族名。各项只留 [0-9A-Za-z._- ] 并限长，含密钥／路径形态整体弃用。 */
    var ZC_COMPOSER_ENV_APP = "ZCode Token Usage Statusbar";
    function zcComposerEnvClean(value, max) {
      var raw = String(value === undefined || value === null ? "" : value).trim();
      if (zcComposerSensitive(raw)) return "";
      return raw.replace(/[^0-9A-Za-z._\- ]/g, "").slice(0, max);
    }
    function zcComposerEnvPluginVersion() {
      /* 版本按参考 sanitizeVersion 收敛：去前导 v、只留 [0-9A-Za-z._-]、至多 32 字符且以数字开头，否则 unknown */
      var raw = String(ZC_STATE.pluginVersion === undefined ? "" : ZC_STATE.pluginVersion).replace(/^v/i, "");
      if (zcComposerSensitive(raw)) return "unknown";
      var cleaned = raw.replace(/[^0-9A-Za-z._-]/g, "").slice(0, 32);
      return /^\d/.test(cleaned) ? cleaned : "unknown";
    }
    function zcComposerEnvZcodeVersion(userAgent) {
      var m = /ZCode\/([0-9][0-9A-Za-z._-]*)/i.exec(String(userAgent || ""));
      return m !== null ? (zcComposerEnvClean(m[1], 32) || "unknown") : "unknown";
    }
    function zcComposerEnvPlatform(userAgentDataPlatform, platform) {
      /* 参考 detectRuntimePlatform：userAgentData.platform 优先、其次 platform；只认 win／mac|darwin／linux，其余 Desktop */
      var raw = String((userAgentDataPlatform || platform) || "").toLowerCase();
      if (raw.indexOf("win") >= 0) return "Windows";
      if (raw.indexOf("mac") >= 0 || raw.indexOf("darwin") >= 0) return "macOS";
      if (raw.indexOf("linux") >= 0) return "Linux";
      return "Desktop";
    }
    function zcComposerEnvOsFrom(platform, version) {
      var low = String(platform || "").toLowerCase();
      var v = zcComposerEnvClean(version, 24);
      var major = parseInt(v, 10);
      if (low.indexOf("win") >= 0) {
        if (Number.isFinite(major) && major >= 13) return "Windows 11";
        return Number.isFinite(major) && major >= 1 ? "Windows 10" : "Windows";
      }
      if (low.indexOf("mac") >= 0 || low.indexOf("darwin") >= 0) return v === "" ? "macOS" : "macOS " + v;
      if (low.indexOf("linux") >= 0) return v === "" ? "Linux" : "Linux " + v.split("-")[0];
      return "Desktop";
    }
    function zcComposerEnvParts() {
      var nav = typeof navigator !== "undefined" ? navigator : {};
      var uad = nav.userAgentData && typeof nav.userAgentData === "object" ? nav.userAgentData : {};
      return {
        plugin: zcComposerEnvPluginVersion(),
        zcode: zcComposerEnvZcodeVersion(nav.userAgent),
        os: zcComposerEnvOsFrom(zcComposerEnvPlatform(typeof uad.platform === "string" ? uad.platform : "", typeof nav.platform === "string" ? nav.platform : ""),
          ZC_STATE.envOsVersion === undefined ? "" : ZC_STATE.envOsVersion)
      };
    }
    function zcComposerEnvLabelFrom(parts) {
      return parts.os + " · ZCode " + parts.zcode + " · Plugin " + parts.plugin;
    }
    function zcComposerEnvSignatureFrom(parts) {
      /* 参考式样：HTML 注释头＋一行斜体摘要 */
      return "<!-- Environment: " + ZC_COMPOSER_ENV_APP + " v" + parts.plugin + " | ZCode v" + parts.zcode + " | " + parts.os + " -->\n\n"
        + "_Environment: Plugin v" + parts.plugin + " · ZCode v" + parts.zcode + " · " + parts.os + "_";
    }
    function zcComposerEnvAppend(body, parts) {
      /* 参考 submitNewIssue 的正文收口：空正文＝只有环境行；已有环境行（注释头或紧凑标签在正文里）不重复；
         其余＝正文、空行、分隔线、环境行 */
      var clean = String(body || "").trim();
      var sig = zcComposerEnvSignatureFrom(parts);
      if (clean === "") return sig;
      if (clean.indexOf("<!-- Environment: " + ZC_COMPOSER_ENV_APP) >= 0 || clean.indexOf("ZCode v" + parts.zcode + " | " + parts.os) >= 0) return clean;
      return clean + "\n\n---\n" + sig;
    }
    function zcComposerTopicBody(rawBody) {
      /* 话题载荷正文（快捷行与抽屉共用）：未勾选原样；勾选按参考收口追加环境信息 */
      var body = typeof rawBody === "string" ? rawBody : "";
      if (ZC_COMPOSER.envChecked === false) return body;
      return zcComposerEnvAppend(body, zcComposerEnvParts());
    }
    function zcComposerTopicWebBody(rawBody) {
      /* 「在浏览器预填打开」的正文（参考 openWebPrefilledIssue）：去首尾空白，勾选时追加一行斜体环境行 */
      var body = typeof rawBody === "string" ? rawBody : "";
      var clean = body.trim();
      if (ZC_COMPOSER.envChecked === false) return clean;
      return (clean + "\n\n---\n_Environment: " + zcComposerEnvLabelFrom(zcComposerEnvParts()) + "_").trim();
    }
    function zcComposerEnvLabel() {
      return zcComposerEnvLabelFrom(zcComposerEnvParts());
    }
    /* 系统版本探测（异步，只探一次）：抽屉打开时若还没探过就探一次；探明后就地刷新预览小字，
       探不到（无 userAgentData／拒绝／异常）只给族名。失败也只探一次，不重试风暴。 */
    function zcComposerEnvProbe() {
      var nav = typeof navigator !== "undefined" ? navigator : {};
      var uad = nav.userAgentData;
      if (ZC_STATE.envOsVersion !== undefined || !uad || typeof uad.getHighEntropyValues !== "function") return;
      ZC_STATE.envOsVersion = "";
      try {
        var pending = uad.getHighEntropyValues(["platformVersion"]);
        if (!pending || typeof pending.then !== "function") return;
        pending.then(function (v) {
          /* 原样存起（族名与白名单收敛都在 zcComposerEnvOsFrom 做）；探不到给空串 */
          ZC_STATE.envOsVersion = v && typeof v.platformVersion === "string" ? v.platformVersion : "";
          zcComposerEnvPreviewRefresh();
        }, function () { /* 探不到：保持只给族名 */ });
      } catch (e) { /* 同上 */ }
    }
    function zcComposerEnvPreviewRefresh() {
      var el = ZC_COMPOSER.dEnvPreviewEl;
      if (el) el.textContent = zcComposerEnvLabel();
    }
    function zcComposerEnvToggled() {
      /* 纯开关（参考同款）：只记状态，正文一字不动 */
      var s = ZC_COMPOSER;
      s.envChecked = !!(s.dEnvEl && s.dEnvEl.checked === true);
    }
    /* ---------- 引用回复（保留；供详情视图「引用」按钮调用；C30 对齐参考 quoteReplyComment）---------- */
    function zcComposerQuoteAuthor(rawAuthor) {
      var author = typeof rawAuthor === "string" ? rawAuthor.trim() : "";
      var clean = "";
      for (var i = 0; i < author.length && clean.length < 64; i += 1) {
        var code = author.charCodeAt(i);
        if (code > 31 && code !== 127) clean += author.charAt(i);
      }
      return clean;
    }
    /* 参考式样：取被引评论第一条非空且非引用行、截 140，生成「> @作者: 该行」＋空行＋结尾 mention。
       全部是引用行／空行时退回整段 trim 后的首 140 字（参考 `|| c.body` 兜底同款）。 */
    function zcComposerQuoteText(input) {
      var opts = input && typeof input === "object" ? input : {};
      var author = zcComposerQuoteAuthor(opts.author);
      var raw = typeof opts.body === "string" ? opts.body : "";
      var trimmedSrc = raw.trim();
      var firstLine = "";
      var lines = trimmedSrc.split(/\r?\n/);
      for (var i = 0; i < lines.length; i += 1) {
        var t = lines[i].trim();
        if (t !== "" && t.indexOf(">") !== 0) { firstLine = t; break; }
      }
      if (firstLine === "") firstLine = trimmedSrc;
      if (firstLine.length > 140) firstLine = firstLine.slice(0, 140);
      var who = author === "" ? zcComposerT("quote.deleted") : author;
      return "> @" + who + ": " + firstLine + "\n\n@" + who + " ";
    }
    /* 引用写入＝整稿重排（参考 setComposerTextAndFocus 同款）：引用块前置、原草稿（trim）随后，
       光标落在末尾 mention 之后并聚焦。 */
    function zcComposerQuote(input) {
      var s = ZC_COMPOSER;
      var block = zcComposerQuoteText(input);
      var cur = typeof s.draft.body === "string" ? s.draft.body.trim() : "";
      var next = cur !== "" ? block + cur : block;
      var ta = s.core && s.core.textarea ? s.core.textarea : null;
      if (ta) {
        ta.value = next;
        var cursor = next.length;
        ta.selectionStart = cursor;
        ta.selectionEnd = cursor;
        if (ta.focus) ta.focus();
      }
      s.draft.body = next;
      zcComposerScheduleDraftSave();
      return block;
    }
    /* ---------- 接话 @作者（mention；W3 的评论行按钮调用；C30/P2-5 对齐参考 focusReplyAt）----------
       语义是「开头接话」：mention 前置到草稿最前（已在开头则原样），光标落在 mention 之后并聚焦。 */
    function zcComposerMention(login) {
      var s = ZC_COMPOSER;
      var author = zcComposerQuoteAuthor(login);
      if (author === "") return false;
      var core = s.core;
      if (!core || !core.textarea) return false;
      zcComposerSwitchMode(core, "write");
      var ta = core.textarea;
      var value = typeof ta.value === "string" ? ta.value : "";
      var mention = "@" + author + " ";
      var next = value.indexOf(mention) === 0 ? value : mention + value;
      ta.value = next;
      var cursor = mention.length;
      ta.selectionStart = cursor;
      ta.selectionEnd = cursor;
      if (ta.focus) ta.focus();
      zcComposerSyncBody();
      zcComposerScheduleDraftSave();
      return true;
    }
    /* ---------- Reaction 状态（T051 保留，逻辑层不变）---------- */
    var ZC_REACTION_CONTENTS = ["+1", "-1", "laugh", "hooray", "confused", "heart", "rocket", "eyes"];
    var ZC_REACTIONS = { table: {}, pending: {}, gens: {}, subs: [] };
    function zcReactionsParseTarget(target) {
      if (typeof target !== "string") return null;
      var m = /^(issue|comment):([1-9][0-9]{0,14})$/.exec(target);
      if (!m) return null;
      var n = Number(m[2]);
      if (!isFinite(n) || n < 1 || n % 1 !== 0) return null;
      if (m[1] === "issue" && n > 2147483647) return null;   /* 与扩展侧 issue 上界同规格 */
      return m[1] === "issue" ? { issue: n } : { commentId: n };
    }
    function zcReactionsLogin() {
      var key = zcComposerIdentityKey();
      return key.indexOf("user:") === 0 ? key.slice(5) : "";
    }
    function zcReactionsEmit(target) {
      var subs = ZC_REACTIONS.subs.slice();
      subs.forEach(function (fn) {
        try { fn(target); } catch (e) { /* 订阅者异常不阻断状态链 */ }
      });
    }
    function zcReactionsToastError(code) {
      if (code === "unknown_outcome") {
        zcComposerToast(zcComposerT("reaction.uncertain"));
      } else if (code === "not_connected" || code === "not_logged_in" || code === "permission" || code === "unsupported") {
        zcComposerToast(zcComposerT("reaction.connect"));
      } else {
        zcComposerToast(zcComposerErrorText(code));
      }
    }
    function zcReactionsLoad(target) {
      var parsed = zcReactionsParseTarget(target);
      if (!parsed) return Promise.resolve({ ok: false, error: "invalid_input" });
      var s = ZC_REACTIONS;
      s.gens[target] = (s.gens[target] || 0) + 1;
      var gen = s.gens[target];
      return zcComposerDraftCall("community_reaction_list", parsed).then(function (res) {
        if (gen !== s.gens[target]) return { ok: false, error: "stale" };
        if (!res || !res.ok) return { ok: false, error: (res && res.error) || "network" };
        var login = zcReactionsLogin();
        var items = res.data && Array.isArray(res.data.items) ? res.data.items : [];
        var entry = { counts: {}, mine: {}, uncertain: false };
        items.forEach(function (item) {
          if (!item || typeof item !== "object") return;
          var content = typeof item.content === "string" && ZC_REACTION_CONTENTS.indexOf(item.content) >= 0 ? item.content : null;
          var id = typeof item.id === "number" && isFinite(item.id) && item.id > 0 && item.id % 1 === 0 ? item.id : null;
          if (content === null || id === null) return;
          entry.counts[content] = (entry.counts[content] || 0) + 1;
          if (login !== "" && item.login === login) entry.mine[content] = id;
        });
        s.table[target] = entry;
        zcReactionsEmit(target);
        return { ok: true };
      }, function () { return { ok: false, error: "network" }; });
    }
    function zcReactionsToggle(target, content) {
      var parsed = zcReactionsParseTarget(target);
      if (!parsed || typeof content !== "string" || ZC_REACTION_CONTENTS.indexOf(content) < 0) {
        return Promise.resolve({ ok: false, error: "invalid_input" });
      }
      var s = ZC_REACTIONS;
      var entry = s.table[target];
      if (!entry || typeof entry !== "object") return Promise.resolve({ ok: false, error: "not_loaded" });
      var pendKey = target + "\u0000" + content;
      if (s.pending[pendKey]) return Promise.resolve({ ok: false, error: "busy" });   /* 在途重复点击忽略 */
      var had = Object.prototype.hasOwnProperty.call(entry.mine, content) && entry.mine[content] !== null;
      var mineId = had ? entry.mine[content] : null;
      var key;
      var countsSnap = {};
      for (key in entry.counts) countsSnap[key] = entry.counts[key];
      var mineSnap = {};
      for (key in entry.mine) mineSnap[key] = entry.mine[key];
      if (had) {
        entry.counts[content] = Math.max(0, (entry.counts[content] || 0) - 1);
        delete entry.mine[content];
      } else {
        entry.counts[content] = (entry.counts[content] || 0) + 1;
        entry.mine[content] = null;   /* 占位：成功后以回包真实 id 替换 */
      }
      zcReactionsEmit(target);
      s.pending[pendKey] = true;
      var payload = { content: content, confirmed: true };
      if (parsed.issue !== undefined) payload.issue = parsed.issue;
      else payload.commentId = parsed.commentId;
      var pending = had
        ? zcComposerDraftCall("community_reaction_drop", { reactionId: mineId, confirmed: true })
        : zcComposerDraftCall("community_reaction_add", payload);
      var revert = function (code, silent) {
        delete s.pending[pendKey];
        if (s.table[target] === entry) {   /* 期间未被重新 load 覆盖才恢复 */
          entry.counts = countsSnap;
          entry.mine = mineSnap;
          if (code === "unknown_outcome") entry.uncertain = true;
        }
        zcReactionsEmit(target);
        if (!silent) zcReactionsToastError(code);
        return { ok: false, error: code };
      };
      return pending.then(function (res) {
        delete s.pending[pendKey];
        if (!res || !res.ok) {
          var err = (res && res.error) || "unknown";
          /* 添加未连接＝连接授权条入口（撤销不弹错误 toast，提示改由授权条承担）；
             撤销路径（had）与其它错误码维持既有 toast 口径 */
          if (!had && (err === "not_connected" || err === "not_logged_in")) {
            revert(err, true);
            zcReactionsGuideConnect(target, content);
            return { ok: false, error: err };
          }
          return revert(err);
        }
        if (!had && s.table[target] === entry && entry.mine[content] === null) {
          var rx = res.data && res.data.reaction && typeof res.data.reaction === "object" ? res.data.reaction : {};
          entry.mine[content] = typeof rx.id === "number" && isFinite(rx.id) && rx.id > 0 && rx.id % 1 === 0 ? rx.id : null;
        }
        zcReactionsEmit(target);
        /* toggle 成功收口（参考 reactSyncedToast）：加与撤都算一次同步 */
        zcComposerToast(zcComposerT("reaction.synced"));
        return { ok: true };
      }, function () { return revert("network"); });
    }
    /* 表情未连接 → 内联授权条（冻结 {kind:"react"} 快照）：授权成功自动重放这一次 toggle 恰一次。 */
    function zcReactionsGuideConnect(target, content) {
      var s = ZC_COMPOSER;
      if (s.snapshot && s.snapshot.kind === "react") return;
      if (s.snapshot && s.authShow) return;   /* 其它场景的连接流程在场：不抢占 */
      zcComposerEnterConnect({ kind: "react", target: target, content: content });
    }
    function zcReactionsOn(fn) {
      if (typeof fn !== "function") return;
      if (ZC_REACTIONS.subs.indexOf(fn) < 0) ZC_REACTIONS.subs.push(fn);
    }
    function zcReactionsOff(fn) {
      var at = ZC_REACTIONS.subs.indexOf(fn);
      if (at >= 0) ZC_REACTIONS.subs.splice(at, 1);
    }
    /* ---------- 发送流程（无确认框；三道前置＝敏感串／空内容／超长）---------- */
    /* 敏感串正则（参考项目 SENSITIVE_RE 同款，函数体内求值避免顶层正则字面量） */
    function zcComposerSensitive(text) {
      if (typeof text !== "string") return false;
      var re = /(?:[A-Za-z]:\\Users\\|\/(?:Users|home)\/[^\s/]+\/|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|Bearer\s+[A-Za-z0-9._-]{12,}|sk-[A-Za-z0-9]{16,}|eyJ[A-Za-z0-9_-]{12,})/i;
      return re.test(text);
    }
    function zcComposerPublishFromEditor() {
      var s = ZC_COMPOSER;
      if (s.sending) return;
      var core = s.core;
      if (!core || !core.textarea) return;
      var body = typeof core.textarea.value === "string" ? core.textarea.value : "";
      var issue = zcComposerIssue();
      if (s.editing) {
        /* T072 编辑模式：目标那条已发布的评论；保留「公开修改」确认框（删除级确认语义） */
        if (issue === null || issue !== s.editing.issue) return;
        zcComposerOpenEditConfirm(body);
        return;
      }
      /* 未选话题时目标＝留言板帖（参考 postMessage／buildThreadComposer 的 ISSUE_NUMBER 兜底同款） */
      var target = issue !== null ? issue : zcComposerBoardIssue();
      if (zcComposerSensitive(body)) { zcComposerToast(zcComposerT("toast.sensitive")); return; }
      if (body.trim() === "") { zcComposerToast(zcComposerT("toast.empty")); return; }
      if (body.length > ZC_COMPOSER_BODY_MAX || body.indexOf("\u0000") >= 0) {
        zcComposerToast(zcComposerT("toast.tooLong"));
        return;
      }
      zcComposerSubmit({ kind: "comment", issue: target, body: body });
    }
    /* 话题提交（快捷行／抽屉共用；直接发送，无确认框；category 随载荷透传，服务端加标题前缀） */
    function zcComposerSubmitTopic(title, body, category) {
      var s = ZC_COMPOSER;
      if (s.sending) return;
      zcComposerSubmit({ kind: "topic", title: title, body: body, category: category });
    }
    function zcComposerApplySending() {
      var s = ZC_COMPOSER;
      if (s.quickStartEl) s.quickStartEl.disabled = s.sending;
      if (s.quickFullEl) s.quickFullEl.disabled = s.sending;
      if (s.publishEl && s.publishEl.isConnected && s.core && s.core.publishText) {
        s.publishEl.disabled = s.sending;
        s.core.publishText.textContent = zcComposerT(s.sending ? "btn.sending" : "btn.send");
      }
      if (s.dPublishEl) {
        s.dPublishEl.disabled = s.sending;
        if (s.dPublishText) s.dPublishText.textContent = zcComposerT(s.sending ? "drawer.publishing" : "drawer.publish");
      }
      if (s.dialogPublishEl && s.dialogPublishEl.isConnected) {
        s.dialogPublishEl.disabled = s.sending;
        if (s.dialogState === "confirm") s.dialogPublishEl.textContent = zcComposerT(s.sending ? "btn.sending" : "confirm.publish");
      }
      if (s.dialogCancelEl && s.dialogCancelEl.isConnected) s.dialogCancelEl.disabled = s.sending;
      if (s.dialogDeleteEl && s.dialogDeleteEl.isConnected) {
        s.dialogDeleteEl.disabled = s.sending;
        if (s.dialogState === "delete") s.dialogDeleteEl.textContent = zcComposerT(s.sending ? "delete.deleting" : "delete.confirm");
      }
    }
    function zcComposerSubmit(snapshot) {
      var s = ZC_COMPOSER;
      if (s.sending) return;
      s.snapshot = null;
      s.sending = true;   /* 本地在途标志先于请求置位：双击不重复提交 */
      snapshot.since = new Date().toISOString();
      snapshot.draftKey = zcComposerDraftKey();   /* 提交时刻的草稿键（留言板回复在 new 键）随快照冻结 */
      snapshot.identityKey = zcComposerIdentityKey();   /* FIX-015：提交时刻的身份键随快照冻结（结算时对账） */
      zcComposerApplySending();
      var pending;
      try {
        pending = snapshot.kind === "topic"
          ? ZC.api.topic({
              title: snapshot.title, body: snapshot.body,
              category: typeof snapshot.category === "string" && snapshot.category !== "" ? snapshot.category : "feedback"
            })
          : snapshot.kind === "edit"
            ? ZC.api.commentEdit({
                commentId: snapshot.commentId, body: snapshot.body,
                expectedBody: snapshot.snapshotBody, expectedUpdatedAt: snapshot.snapshotUpdatedAt
              })
            : ZC.api.comment(snapshot.issue, snapshot.body);
      } catch (e) {
        zcComposerSettle(snapshot, { ok: false, code: "unsupported" });
        return;
      }
      pending.then(function (res) {
        zcComposerSettle(snapshot, res || { ok: false, code: "network" });
      }, function () {
        zcComposerSettle(snapshot, { ok: false, code: "network" });
      });
    }
    /* 失败回填：优先用回包 draft 原样带回；回填后立即按快照帖键持久化。
       FIX-015：写请求在途期间账号已切换（快照身份键 ≠ 当前身份）则整段跳过——A 的内容
       绝不回填 B 的编辑器、绝不落 B 的草稿桶（A 的草稿留在 A 自己的桶里）。 */
    function zcComposerRestoreDraft(snapshot, res) {
      var s = ZC_COMPOSER;
      if (!zcComposerSnapshotOwned(snapshot)) return;
      if (snapshot.kind === "delete") return;
      if (snapshot.kind === "react") return;
      if (snapshot.kind === "edit") { zcComposerReflectDraft(); return; }
      var d = res && res.data && res.data.draft && typeof res.data.draft === "object" ? res.data.draft : null;
      if (snapshot.kind === "topic") {
        s.draft.title = d && typeof d.title === "string" ? d.title : (typeof snapshot.title === "string" ? snapshot.title : "");
        s.draft.body = d && typeof d.body === "string" ? d.body : (typeof snapshot.body === "string" ? snapshot.body : "");
      } else {
        s.draft.body = d && typeof d.body === "string" ? d.body : (typeof snapshot.body === "string" ? snapshot.body : "");
      }
      zcComposerReflectDraft();
      zcComposerCancelDraftTimer();
      zcComposerPersistKey(zcComposerSnapshotKeyOf(snapshot));
    }
    /* 写后联动（C6）：弹幕道即时上屏（meta.fresh＝编辑器发出）＋列表卡 is-fresh 翡翠描边。
       消费方缺席／异常一律静默（联动不改变写链结果）。 */
    function zcComposerTickerItem(issue, id, body, url) {
      /* 56-activity 的 zcActFromComment 口径：type:"issue"＋数字 id＋issueNumber；作者取当前登录名 */
      var item = { type: "issue", id: id, issueNumber: issue, body: body, createdAt: new Date().toISOString() };
      var login = zcReactionsLogin();
      if (login !== "") item.author = login;
      if (url) item.htmlUrl = url;
      return item;
    }
    function zcComposerAfterReplyPosted(issue, item) {
      if (ZC.ticker && typeof ZC.ticker.ingest === "function") {
        try { ZC.ticker.ingest("comments", { ok: true, items: [item] }, { issue: issue, fresh: true }); } catch (e) { /* 联动缺席不阻断 */ }
      }
      if (ZC.list && typeof ZC.list.markFresh === "function") {
        try { ZC.list.markFresh(issue); } catch (e) { /* 同上 */ }
      }
    }
    function zcComposerSettle(snapshot, res) {
      var s = ZC_COMPOSER;
      s.sending = false;
      zcComposerApplySending();
      if (res && res.ok) {
        s.unknown = null;
        zcComposerCloseDialog();
        if (snapshot.kind === "topic") {
          var number = res.data && typeof res.data.number === "number" ? res.data.number : null;
          zcComposerCancelDraftTimer();
          if (zcComposerSnapshotOwned(snapshot)) {
            zcComposerDraftDrop("new");   /* 成功才清空：持久层同步删除（内存清空紧随；FIX-015 换号后不删 B 名下草稿） */
            s.draft.title = "";
            s.draft.body = "";
          }
          s.envChecked = true;   /* 发布成功后环境签名开关复位为缺省（勾选） */
          s.dCat = "feedback";   /* 分类同样只在成功后复位（参考 issueForm.category 同款） */
          if (s.mode === "topic") zcComposerCloseDrawer(true);
          zcComposerReflectDraft();
          zcComposerRenderComposer();
          zcComposerToast(zcComposerT("toast.created", { number: number === null ? "?" : number }));
          if (number !== null) {
            /* 写后联动：新帖卡即刻 is-fresh；静默整仓刷新（不打断随后的开详情） */
            if (ZC.list && typeof ZC.list.markFresh === "function") {
              try { ZC.list.markFresh(number); } catch (e) { /* 联动缺席不阻断 */ }
            }
            if (ZC.filters && typeof ZC.filters.reload === "function") {
              try { zcFgPriorityWrap(ZC.filters.reload({ refresh: true })); } catch (e) { /* 同上；FIX-007 写后优先在途（自动拍让位） */ }
            }
            if (ZC.select && typeof ZC.select === "function") ZC.select(number);
          }
        } else if (snapshot.kind === "edit") {
          /* T072 编辑成功：退出编辑态并丢弃回复草稿备份，就地更新该条评论 */
          var editData = res.data && typeof res.data === "object" ? res.data : {};
          s.editing = null;
          s.replyBackup = null;
          s.draft.body = "";
          zcComposerReflectDraft();
          zcComposerRenderComposer();
          zcComposerToast(zcComposerT("edit.applied"));
          zcComposerNotifyDetail("applyEdit", {
            id: snapshot.commentId,
            body: typeof editData.body === "string" ? editData.body
              : (typeof snapshot.body === "string" ? snapshot.body.trim() : ""),
            updatedAt: typeof editData.updatedAt === "string" ? editData.updatedAt : null
          });
        } else if (snapshot.kind === "delete") {
          s.pendingDelete = null;
          zcComposerToast(zcComposerT("delete.done"));
          zcComposerNotifyDetail("applyDelete", snapshot.commentId);
        } else {
          var number2 = res.data && typeof res.data.number === "number" ? res.data.number : snapshot.issue;
          var url = res.data && typeof res.data.html_url === "string" ? res.data.html_url : null;
          zcComposerCancelDraftTimer();
          if (zcComposerSnapshotOwned(snapshot)) {   /* FIX-015：换号后不删 B 名下草稿、不清 B 编辑器 */
            zcComposerDraftDrop(zcComposerSnapshotKeyOf(snapshot));
            s.draft.body = "";
            if (s.core && s.core.textarea) s.core.textarea.value = "";
          }
          if (s.core) zcComposerSwitchMode(s.core, "write");
          zcComposerSetInsertOpen(s.core, false);
          zcComposerReflectDraft();
          /* 回帖落地（参考 postMessage 同款）：写入回执就地插进楼层列表并标「刚刚上屏」，不等
             任何后续请求——本地读预算吃紧时评论重拉会被退回，用户就看不到自己刚发的回复 */
          var postedBody = res.data && typeof res.data.body === "string" ? res.data.body : "";
          var postedId = res.data && typeof res.data.id === "number" ? res.data.id : null;
          zcComposerNotifyDetail("applyComment", {
            issue: number2, id: postedId,
            body: postedBody,
            htmlUrl: url
          });
          /* 写后联动：弹幕道即时上屏＋列表卡 is-fresh */
          zcComposerAfterReplyPosted(number2, zcComposerTickerItem(number2, postedId, postedBody, url));
          /* connect 快照可带 onDone：补发成功后恰一次回调写回执（失败／取消不回调） */
          if (typeof snapshot.onDone === "function") {
            var done = snapshot.onDone;
            snapshot.onDone = null;
            done({
              ok: true, id: postedId, number: number2,
              body: postedBody,
              html_url: res.data && typeof res.data.html_url === "string" ? res.data.html_url : null
            });
          }
          zcComposerToast(zcComposerT("toast.posted", { number: number2 }),
            url ? { label: zcComposerT("toast.viewFloor"), fn: function () { zcComposerOpenExternal(url); } } : null);
        }
        return;
      }
      var code = res && typeof res.code === "string" ? res.code : (res && typeof res.error === "string" ? res.error : "unknown");
      /* unknown_outcome 与写入的客户端超时都只走「先查再重试」，绝不自动重发 */
      if (code === "unknown_outcome" || code === "timeout") { zcComposerEnterUnknown(snapshot, res); return; }
      if (code === "not_connected" || code === "not_logged_in") { zcComposerEnterConnect(snapshot); return; }
      zcComposerCloseDialog();
      if (snapshot.kind === "edit") {
        zcComposerToast(zcComposerManageFailText(code));
        return;
      }
      if (snapshot.kind === "delete") {
        s.pendingDelete = null;
        zcComposerToast(zcComposerManageFailText(code));
        return;
      }
      zcComposerRestoreDraft(snapshot, res);
      /* 话题与回帖失败分词条（参考 toastIssueFailed／toastPostFailed 分立同款） */
      zcComposerToast(zcComposerT(snapshot.kind === "topic" ? "toast.topicFailed" : "toast.failed",
        { msg: zcComposerErrorText(code) }));
    }
    /* ---------- 本人评论管理（T072 保留）---------- */
    function zcComposerNotifyDetail(method, payload) {
      if (!ZC.detail || typeof ZC.detail[method] !== "function") return;
      try { ZC.detail[method](payload); } catch (e) { /* 详情缺席/异常不改变写链结果 */ }
    }
    function zcComposerManageFailText(code) {
      if (code === "conflict") return zcComposerT("edit.conflict");
      if (code === "not_found") return zcComposerT("edit.notFound");
      return zcComposerErrorText(code);
    }
    function zcComposerUnknownText(kind) {
      if (kind === "topic") return "unknown.topic";
      if (kind === "edit") return "edit.unknown";
      if (kind === "delete") return "delete.unknown";
      return "unknown.comment";
    }
    /* 正文摘要（删除确认框）：渲染器纯文本化＋压平空白＋截 200。 */
    function zcComposerExcerpt(raw) {
      var text = typeof raw === "string" ? raw : "";
      var renderer = typeof ZC.markdown === "object" && ZC.markdown !== null ? ZC.markdown : null;
      if (renderer !== null && typeof renderer.extractText === "function") {
        try { text = renderer.extractText(text); } catch (e) { text = typeof raw === "string" ? raw : ""; }
      }
      text = String(text).replace(/\s+/g, " ").trim();
      return text.length > 200 ? text.slice(0, 200) + "…" : text;
    }
    function zcComposerOpenCommentEdit(info) {
      var s = ZC_COMPOSER;
      if (s.sending || s.editing || s.mode === "topic") return false;
      var i = info && typeof info === "object" ? info : {};
      var commentId = typeof i.commentId === "number" && i.commentId > 0 ? i.commentId : null;
      var issue = typeof i.issue === "number" && i.issue > 0 ? i.issue : null;
      if (commentId === null || issue === null || issue !== zcComposerIssue()) return false;
      zcComposerCancelDraftTimer();
      var key = zcComposerDraftKey();
      zcComposerPersistKey(key);   /* 回复草稿先落盘（编辑期间不动它） */
      s.replyBackup = { key: key, title: s.draft.title, body: s.draft.body };
      s.editing = {
        commentId: commentId, issue: issue,
        snapshotBody: typeof i.snapshotBody === "string" ? i.snapshotBody : (typeof i.body === "string" ? i.body : ""),
        snapshotUpdatedAt: typeof i.snapshotUpdatedAt === "string" ? i.snapshotUpdatedAt : null,
        createdAt: typeof i.createdAt === "string" ? i.createdAt : null
      };
      s.mode = "reply";
      s.draft.body = typeof i.body === "string" ? i.body : "";
      zcComposerRenderComposer();
      zcComposerReflectDraft();
      var core = s.core;
      if (core && core.textarea && core.textarea.focus) core.textarea.focus();
      return true;
    }
    function zcComposerExitEdit() {
      var s = ZC_COMPOSER;
      if (!s.editing) return;
      s.editing = null;
      var backup = s.replyBackup;
      s.replyBackup = null;
      if (backup) {
        if (backup.key === "new") s.draft.title = backup.title;
        s.draft.body = backup.body;
      }
      zcComposerRenderComposer();
      zcComposerReflectDraft();
    }
    /* 编辑确认框（唯一保留的发布类确认：改的是已发布的公开内容） */
    function zcComposerOpenEditConfirm(body) {
      var s = ZC_COMPOSER;
      if (ZC_CHROME.open) zcChromeCloseSettings(false);
      if (ZC.quick && typeof ZC.quick.closeDialog === "function") ZC.quick.closeDialog();
      s.editPendingBody = body;
      var issue = zcComposerIssue();
      s.snapshot = {
        kind: "edit", commentId: s.editing.commentId, issue: issue,
        body: body, snapshotBody: s.editing.snapshotBody, snapshotUpdatedAt: s.editing.snapshotUpdatedAt
      };
      zcComposerRenderDialog("confirm");
    }
    function zcComposerOpenCommentDelete(info) {
      var s = ZC_COMPOSER;
      if (s.sending) return false;
      var i = info && typeof info === "object" ? info : {};
      var commentId = typeof i.commentId === "number" && i.commentId > 0 ? i.commentId : null;
      var issue = typeof i.issue === "number" && i.issue > 0 ? i.issue : null;
      if (commentId === null || issue === null) return false;
      if (ZC_CHROME.open) zcChromeCloseSettings(false);
      if (ZC.quick && typeof ZC.quick.closeDialog === "function") ZC.quick.closeDialog();
      s.pendingDelete = {
        commentId: commentId, issue: issue,
        body: typeof i.body === "string" ? i.body : "",
        createdAt: typeof i.createdAt === "string" ? i.createdAt : null
      };
      zcComposerRenderDialog("delete");
      return true;
    }
    function zcComposerConfirmDelete() {
      var s = ZC_COMPOSER;
      var target = s.pendingDelete;
      if (!target || s.sending || s.dialogState !== "delete") return;
      var snapshot = { kind: "delete", commentId: target.commentId, issue: target.issue };
      s.sending = true;
      zcComposerApplySending();
      var pending;
      try {
        pending = ZC.api.commentDelete(target.commentId);
      } catch (e) {
        zcComposerSettle(snapshot, { ok: false, code: "unsupported" });
        return;
      }
      pending.then(function (res) {
        zcComposerSettle(snapshot, res || { ok: false, code: "network" });
      }, function () {
        zcComposerSettle(snapshot, { ok: false, code: "network" });
      });
    }
    /* ---------- 浮层（#zc-dialog：编辑确认／删除确认／unknown 三族；连接已改内联授权条）---------- */
    function zcComposerCloseDialog() {
      var s = ZC_COMPOSER;
      s.dialogState = null;
      s.snapshot = null;
      s.dialogPublishEl = null;
      s.dialogCancelEl = null;
      s.dialogDeleteEl = null;
      s.pendingDelete = null;
      s.editPendingBody = null;
      var host = document.getElementById("zc-dialog");
      if (host) { host.hidden = true; zcClear(host); }
      zcComposerSweep();
    }
    function zcComposerCancelDialog() {
      if (ZC_COMPOSER.sending) return;
      var wasEdit = ZC_COMPOSER.dialogState === "confirm";
      ZC_COMPOSER.dialogState = null;
      ZC_COMPOSER.editPendingBody = null;
      ZC_COMPOSER.dialogPublishEl = null;
      ZC_COMPOSER.dialogCancelEl = null;
      ZC_COMPOSER.dialogDeleteEl = null;
      ZC_COMPOSER.pendingDelete = null;
      if (wasEdit) ZC_COMPOSER.snapshot = null;
      var host = document.getElementById("zc-dialog");
      if (host) { host.hidden = true; zcClear(host); }
      zcComposerSweep();
    }
    function zcComposerDialogKeydown(ev) {
      if (!ZC_COMPOSER.dialogState) return;   /* 浮层不是 composer 的（设置面板等）：不处理 */
      if (ZC_COMPOSER.sending) return;
      if (ev && ev.key === "Escape") zcComposerCancelDialog();
      /* Enter 在浮层内一律不提交：编辑发布只经「发布」、删除只经「删除」按钮的显式点击 */
    }
    function zcComposerRenderDialog(state) {
      var s = ZC_COMPOSER;
      var host = document.getElementById("zc-dialog");
      if (!host) return;
      zcClear(host);
      s.dialogState = state;
      s.dialogPublishEl = null;
      s.dialogCancelEl = null;
      s.dialogDeleteEl = null;
      var panel = zcEl("div", {
        id: "zc-comp-dialog", class: "zc-comp-dialog", role: "dialog",
        "aria-label": zcComposerT(state === "delete" ? "delete.title" : "confirm.title")
      });
      if (state === "confirm" && s.snapshot && s.snapshot.kind === "edit") {
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-scope", text: zcComposerT("confirm.scope.edit") }));
        var bodyBox = zcEl("div", { id: "zc-comp-confirm-body", class: "zc-comp-confirm-body" });
        if (s.snapshot.body) {
          var frag = ZC.markdown && typeof ZC.markdown.render === "function" ? ZC.markdown.render(s.snapshot.body) : null;
          if (frag) bodyBox.appendChild(frag);
          else bodyBox.appendChild(document.createTextNode(s.snapshot.body));
        } else {
          bodyBox.appendChild(zcEl("p", { class: "zc-comp-preview-empty", text: zcComposerT("confirm.noBody") }));
        }
        panel.appendChild(bodyBox);
        var row = zcEl("div", { class: "zc-comp-dialog-actions" });
        var cancel = zcEl("button", { id: "zc-comp-confirm-cancel", class: "zc-btn", type: "button", text: zcComposerT("confirm.cancel") });
        zcComposerTrack(cancel, "click", zcComposerCancelDialog);
        var publish = zcEl("button", { id: "zc-comp-confirm-publish", class: "zc-btn zc-btn-primary", type: "button", text: zcComposerT("confirm.publish") });
        zcComposerTrack(publish, "click", zcComposerConfirmEditPublish);
        row.appendChild(cancel);
        row.appendChild(publish);
        panel.appendChild(row);
        s.dialogCancelEl = cancel;
        s.dialogPublishEl = publish;
      } else if (state === "unknown" && s.unknown) {
        var snap = s.unknown.snapshot;
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-scope", text: zcComposerT(zcComposerUnknownText(snap.kind)) }));
        var row3 = zcEl("div", { class: "zc-comp-dialog-actions" });
        /* R2-A：话题链同样有「先查」读回（community_topic_verify，按标题＋时间窗），四类写链
           unknown_outcome 一律只给「先查／知道了」，绝不自动重发。 */
        var check = zcEl("button", {
          id: "zc-comp-unknown-check", class: "zc-btn zc-btn-primary", type: "button",
          text: zcComposerT(s.unknown.checking ? "unknown.checking"
            : snap.kind === "edit" ? "edit.check" : snap.kind === "delete" ? "delete.check" : "unknown.check")
        });
        check.disabled = s.unknown.checking;
        zcComposerTrack(check, "click", zcComposerVerify);
        row3.appendChild(check);
        var close = zcEl("button", { id: "zc-comp-unknown-close", class: "zc-btn", type: "button", text: zcComposerT("unknown.close") });
        zcComposerTrack(close, "click", zcComposerCloseDialog);
        row3.appendChild(close);
        panel.appendChild(row3);
      } else if (state === "deleteRetry" && s.unknown) {
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-scope", text: zcComposerT("delete.unknown") }));
        panel.appendChild(zcEl("p", { class: "zc-comp-oauth-note", text: zcComposerT("delete.stillThere") }));
        var rowD = zcEl("div", { class: "zc-comp-dialog-actions" });
        var recheckD = zcEl("button", { id: "zc-comp-unknown-recheck", class: "zc-btn zc-btn-primary", type: "button", text: zcComposerT(s.unknown.checking ? "unknown.checking" : "delete.check") });
        recheckD.disabled = s.unknown.checking;
        zcComposerTrack(recheckD, "click", zcComposerVerify);
        var closeD = zcEl("button", { id: "zc-comp-unknown-close", class: "zc-btn", type: "button", text: zcComposerT("unknown.close") });
        zcComposerTrack(closeD, "click", zcComposerCloseDialog);
        rowD.appendChild(recheckD);
        rowD.appendChild(closeD);
        panel.appendChild(rowD);
      } else if (state === "editRetry" && s.unknown) {
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-scope", text: zcComposerT("edit.unknown") }));
        panel.appendChild(zcEl("p", { class: "zc-comp-oauth-note", text: zcComposerT("edit.notApplied") }));
        var rowE = zcEl("div", { class: "zc-comp-dialog-actions" });
        var recheckE = zcEl("button", { id: "zc-comp-unknown-recheck", class: "zc-btn zc-btn-primary", type: "button", text: zcComposerT(s.unknown.checking ? "unknown.checking" : "edit.check") });
        recheckE.disabled = s.unknown.checking;
        zcComposerTrack(recheckE, "click", zcComposerVerify);
        var closeE = zcEl("button", { id: "zc-comp-unknown-close", class: "zc-btn", type: "button", text: zcComposerT("unknown.close") });
        zcComposerTrack(closeE, "click", zcComposerCloseDialog);
        rowE.appendChild(recheckE);
        rowE.appendChild(closeE);
        panel.appendChild(rowE);
      } else if (state === "recheck" && s.unknown) {
        /* R2-A：查询没完成的提示文案随写链类别（话题用 unknown.topic，其余维持评论口径）。 */
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-scope", text: zcComposerT(zcComposerUnknownText(s.unknown.snapshot && s.unknown.snapshot.kind)) }));
        panel.appendChild(zcEl("p", { class: "zc-comp-oauth-note", text: zcComposerT("unknown.recheckNote") }));
        var row4 = zcEl("div", { class: "zc-comp-dialog-actions" });
        var recheck = zcEl("button", { id: "zc-comp-unknown-recheck", class: "zc-btn zc-btn-primary", type: "button", text: zcComposerT("unknown.recheck") });
        zcComposerTrack(recheck, "click", zcComposerVerify);
        var close2 = zcEl("button", { id: "zc-comp-unknown-close", class: "zc-btn", type: "button", text: zcComposerT("unknown.close") });
        zcComposerTrack(close2, "click", zcComposerCloseDialog);
        row4.appendChild(recheck);
        row4.appendChild(close2);
        panel.appendChild(row4);
      } else if (state === "delete" && s.pendingDelete) {
        var target = s.pendingDelete;
        panel.appendChild(zcEl("p", { class: "zc-comp-dialog-scope", text: zcComposerT("delete.scope", {
          repo: ZC_GH_REPO_SLUG,
          number: target.issue,
          time: typeof target.createdAt === "string" && target.createdAt !== "" ? target.createdAt.slice(0, 10) : "?"
        }) }));
        var targetBody = zcEl("div", { id: "zc-comp-delete-body", class: "zc-comp-confirm-body" });
        var excerpt = zcComposerExcerpt(target.body);
        targetBody.appendChild(zcEl("p", { class: "zc-comp-preview-empty", text: excerpt === "" ? zcComposerT("confirm.noBody") : excerpt }));
        panel.appendChild(targetBody);
        var row6 = zcEl("div", { class: "zc-comp-dialog-actions" });
        var delCancel = zcEl("button", { id: "zc-comp-delete-cancel", class: "zc-btn", type: "button", text: zcComposerT("confirm.cancel") });
        zcComposerTrack(delCancel, "click", zcComposerCancelDialog);
        var delConfirm = zcEl("button", { id: "zc-comp-delete-confirm", class: "zc-btn zc-btn-primary", type: "button", text: zcComposerT("delete.confirm") });
        zcComposerTrack(delConfirm, "click", zcComposerConfirmDelete);
        row6.appendChild(delCancel);
        row6.appendChild(delConfirm);
        panel.appendChild(row6);
        s.dialogCancelEl = delCancel;
        s.dialogDeleteEl = delConfirm;
      } else {
        return;   /* 状态与数据不匹配：不动浮层（不出现空壳面板） */
      }
      host.appendChild(panel);
      host.hidden = false;
      var first = panel.querySelector("button");
      if (first && first.focus) first.focus();
      zcComposerSweep();
    }
    function zcComposerConfirmEditPublish() {
      var s = ZC_COMPOSER;
      if (!s.snapshot || s.snapshot.kind !== "edit" || s.sending || s.dialogState !== "confirm") return;
      var snapshot = s.snapshot;
      s.snapshot = null;
      zcComposerSubmit(snapshot);
    }
    /* ---------- 内联授权条（.zc-auth-bar；全部连接入口的唯一面）---------- */
    function zcComposerConnectNeedText(snapshot) {
      var kind = snapshot && typeof snapshot.kind === "string" ? snapshot.kind : "";
      if (kind === "topic") return zcComposerT("connect.needTopic");
      if (kind === "comment") return zcComposerT("connect.needReply", { number: snapshot.issue });
      if (kind === "edit" || kind === "delete") return zcComposerT("connect.needManage");
      if (kind === "react") return zcComposerT("connect.needReact");
      return zcComposerT("connect.need");
    }
    function zcComposerRenderAuthBar(host) {
      host.appendChild(zcComposerBuildAuthBar());
    }
    function zcComposerBuildAuthBar() {
      var s = ZC_COMPOSER;
      var bar = zcEl("div", { class: "zc-auth-bar", "data-zc-auth-bar": "true" });
      var text = zcEl("div", { class: "zc-auth-text" });
      text.appendChild(zcIcon("key", "zc-comp-tool-ico", "·"));
      var o = s.oauth;
      if (o && o.phase === "pending" && typeof o.userCode === "string" && o.userCode !== "") {
        text.appendChild(document.createTextNode(zcComposerT(o.copied ? "oauth.codeHint" : "oauth.codeHintPlain", { code: o.userCode })));
        text.appendChild(zcEl("span", { id: "zc-comp-oauth-code", class: "zc-auth-code", text: o.userCode }));
      } else {
        if (s.connectError === "unsupported") {
          text.appendChild(document.createTextNode(zcComposerT("connect.fail", { message: zcComposerT("error.not_connected") })));
        } else {
          text.appendChild(document.createTextNode(zcComposerConnectNeedText(s.snapshot)));
        }
      }
      var ops = zcEl("div", { class: "zc-auth-ops" });
      if (o && o.phase === "pending") {
        var copy = zcEl("button", { id: "zc-comp-oauth-copy", class: "zc-cbtn is-sm is-primary", type: "button", text: zcComposerT("oauth.copy") });
        zcComposerTrack(copy, "click", zcComposerOauthCopy);
        var cancel = zcEl("button", { id: "zc-comp-oauth-cancel", class: "zc-cbtn is-sm", type: "button", text: zcComposerT("confirm.cancel") });
        zcComposerTrack(cancel, "click", zcComposerOauthCancel);
        ops.appendChild(copy);
        ops.appendChild(cancel);
      } else {
        var connect = zcEl("button", {
          id: "zc-comp-connect", class: "zc-cbtn is-sm is-primary", type: "button",
          "data-action": "start-github-auth"
        });
        connect.disabled = s.connecting;
        connect.appendChild(zcIcon("link", "zc-comp-tool-ico", "·"));
        connect.appendChild(document.createTextNode(zcComposerT(s.connecting ? "connect.connecting" : "connect.button")));
        zcComposerTrack(connect, "click", function () { zcComposerConnect(s.snapshot); });
        ops.appendChild(connect);
        if (s.snapshot && (s.snapshot.kind !== "react" || zcComposerReactIssueOf(s.snapshot) !== null)) {
          var fallback = zcEl("button", {
            id: "zc-comp-connect-fallback", class: "zc-cbtn is-sm", type: "button",
            "data-action": "copy-draft-open-github"
          });
          fallback.appendChild(zcIcon("external", "zc-comp-tool-ico", "⧉"));
          fallback.appendChild(document.createTextNode(zcComposerT("connect.fallback")));
          zcComposerTrack(fallback, "click", function () { zcComposerConnectFallback(s.snapshot); });
          ops.appendChild(fallback);
        }
      }
      bar.appendChild(text);
      bar.appendChild(ops);
      return bar;
    }
    /* 兜底外跳 URL 双重校验：只认本仓两种形态——issues/<正整数>、issues/new 与仅含 title／body 的查询 */
    function zcComposerFallbackUrlOk(url) {
      if (typeof url !== "string" || url === "" || url.length > 2048) return false;
      if (url.indexOf("\\") >= 0 || /[\s\u0000-\u001f\u007f]/.test(url)) return false;
      var newPrefix = ZC_COMPOSER_ISSUE_NEW_URL + "?";
      if (url === ZC_COMPOSER_ISSUE_NEW_URL) return true;
      if (url.indexOf(newPrefix) === 0) {
        var keys = url.slice(newPrefix.length).split("&").map(function (pair) {
          return pair.split("=")[0];
        });
        return keys.length >= 1 && keys.every(function (key) { return key === "title" || key === "body"; });
      }
      var issuePrefix = ZC_COMPOSER_ISSUES_URL + "/";
      if (url.indexOf(issuePrefix) !== 0) return false;
      var issueRe = /^([1-9][0-9]{0,14})$/;
      return issueRe.test(url.slice(issuePrefix.length));
    }
    /* 剪贴板 best-effort：写失败静默，绝不阻断外跳 */
    function zcComposerCopyText(text) {
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          var pending = navigator.clipboard.writeText(text);
          if (pending && typeof pending.then === "function") {
            pending.then(function () { /* 复制成功无副作用 */ }, function () { /* 写入失败静默 */ });
          }
        }
      } catch (e) { /* 剪贴板不可用不连累外跳 */ }
    }
    /* 表情快照 → 所属帖号：issue 目标直取；comment 目标取当前打开的帖；拿不到返回 null */
    function zcComposerReactIssueOf(snapshot) {
      var parsed = zcReactionsParseTarget(snapshot && typeof snapshot.target === "string" ? snapshot.target : "");
      if (!parsed) return null;
      return parsed.issue !== undefined ? parsed.issue : zcComposerIssue();
    }
    /* 兜底「复制草稿去 GitHub 打开」／抽屉「在浏览器预填打开」：新话题开预填 issues/new（URL 只由
       常量＋encodeURIComponent 草稿拼出）；其余场景复制当前草稿正文（非空时）→ toast → 打开原帖。 */
    function zcComposerConnectFallback(snapshot) {
      var s = ZC_COMPOSER;
      var kind = snapshot && typeof snapshot.kind === "string" ? snapshot.kind : "";
      if (kind === "topic") {
        var params = [];
        var title = typeof snapshot.title === "string" ? snapshot.title : "";
        var body = typeof snapshot.body === "string" ? snapshot.body : "";
        if (title) params.push("title=" + encodeURIComponent(title));
        if (body) params.push("body=" + encodeURIComponent(body));
        var url = ZC_COMPOSER_ISSUE_NEW_URL + (params.length ? "?" + params.join("&") : "");
        if (!zcComposerFallbackUrlOk(url)) return;
        zcComposerOpenExternal(url);
        return;
      }
      var issue;
      if (kind === "react") {
        issue = zcComposerReactIssueOf(snapshot);
        if (issue === null) return;
      } else if (kind === "comment" || kind === "edit" || kind === "delete") {
        issue = typeof snapshot.issue === "number" ? snapshot.issue : zcComposerIssue();
      } else return;
      var target = ZC_COMPOSER_ISSUES_URL + "/" + issue;
      if (!zcComposerFallbackUrlOk(target)) return;
      var draft = typeof s.draft.body === "string" ? s.draft.body.trim() : "";
      if (draft) zcComposerCopyText(draft);
      zcComposerToast(zcComposerT("toast.draftCopied"));
      zcComposerOpenExternal(target);
    }
    /* ---------- 连接流程（单入口 gh→设备码；授权成功按快照自动重放）---------- */
    var ZC_COMPOSER_OAUTH_DEVICE_URL = "https:/" + "/github" + ".com/login/device";
    var ZC_COMPOSER_ISSUES_URL = "https:"
      + "//"
      + "github"
      + ".com/" + ZC_GH_REPO_SLUG + "/issues",
      ZC_COMPOSER_ISSUE_NEW_URL = ZC_COMPOSER_ISSUES_URL + "/new";
    function zcComposerLoginOf(data) {
      var d = data && typeof data === "object" ? data : null;
      if (d && d.identity && typeof d.identity === "object" && typeof d.identity.login === "string"
        && /^[A-Za-z0-9-]{1,39}$/.test(d.identity.login)) return d.identity.login;
      if (d && typeof d.identityKey === "string" && d.identityKey.indexOf("user:") === 0) {
        var login = d.identityKey.slice(5);
        if (/^[A-Za-z0-9-]{1,39}$/.test(login)) return login;
      }
      return "";
    }
    /* 在途任务结算（唯一出口）：先清在途标志再动界面 */
    function zcComposerConnectSettle(result) {
      var s = ZC_COMPOSER;
      var job = s.connectJob;
      s.connecting = false;
      s.connectJob = null;
      if (job && typeof job.resolve === "function") job.resolve(result);
    }
    /* 取消／unmount：清设备码轮询钟并对未决会话补一次 cancel（fire-and-forget），按 cancelled 结算 */
    function zcComposerConnectAbort() {
      var s = ZC_COMPOSER;
      var job = s.connectJob;
      zcComposerOauthStop();
      if (!job) return;
      s.connecting = false;
      s.connectJob = null;
      job.resolve({ ok: false, code: "cancelled" });
    }
    /* 发起连接（唯一对外入口）：授权条在场化→先冲账→gh 优先。snapshotOrNull；重入返回在途 Promise。 */
    function zcComposerConnect(snapshot) {
      var s = ZC_COMPOSER;
      if (s.connectJob) return s.connectJob.promise;
      if (s.sending) return Promise.resolve({ ok: false, code: "busy" });
      var snap = snapshot && typeof snapshot === "object" ? snapshot : null;
      var job = { snapshot: snap, resolve: null, promise: null };
      job.promise = new Promise(function (resolve) { job.resolve = resolve; });
      s.connectJob = job;
      s.connecting = true;
      s.connectError = "";
      if (snap) s.snapshot = snap;
      s.authShow = true;
      if (s.draftTimer != null) {
        /* 发起连接前先冲账：此刻扩展侧身份还是旧的，未决草稿按旧身份落盘 */
        zcComposerCancelDraftTimer();
        zcComposerPersistKey(zcComposerDraftKey());
      }
      zcComposerRenderComposer();
      zcComposerGhStep(job);
      return job.promise;
    }
    /* 第一步 gh：失败码（除 unsupported＝桥缺席按原文案报错）一律自动转设备码 */
    function zcComposerGhStep(job) {
      var s = ZC_COMPOSER;
      var pending;
      try {
        pending = ZC.api.login("connect");
      } catch (e) {
        s.connecting = false;
        s.connectError = "unsupported";
        zcComposerRenderComposer();
        zcComposerToast(zcComposerT("connect.fail", { message: zcComposerErrorText("not_connected") }));
        zcComposerConnectSettle({ ok: false, code: "unsupported" });
        return;
      }
      pending.then(function (res) {
        if (s.connectJob !== job) return;   // 已取消／已换流程：迟到回包丢弃
        if (res && res.ok) {
          zcComposerConnectSuccess(job, res.data);
          return;
        }
        var code = res && typeof res.code === "string" ? res.code : "unknown";
        if (code === "unsupported") {
          s.connecting = false;
          s.connectError = "unsupported";
          zcComposerRenderComposer();
          zcComposerToast(zcComposerT("connect.fail", { message: zcComposerErrorText("not_connected") }));
          zcComposerConnectSettle({ ok: false, code: code });
          return;
        }
        s.connectError = "";
        zcComposerOauthBegin(job);   // gh 未装／未登录／网络等：自动转浏览器设备码
      }, function () {
        if (s.connectJob !== job) return;
        s.connectError = "";
        zcComposerOauthBegin(job);
      });
    }
    /* 连接收口（gh 或设备码 authorized 共用）：话题／回复／表情自动重放冻结快照恰一次；
       编辑／删除回各自确认框须显式点按钮；独立连接关条不写。 */
    function zcComposerConnectSuccess(job, data) {
      var s = ZC_COMPOSER;
      var login = zcComposerLoginOf(data);
      zcComposerConnectSettle({ ok: true, login: login });
      var snap = job.snapshot;
      var who = login === "" ? "GitHub" : login;
      s.authShow = false;
      if (!snap) {
        s.snapshot = null;
        zcComposerRenderComposer();
        zcComposerToast(zcComposerT("toast.connectedReady", { login: who }));
        return;
      }
      if (snap.kind === "topic" || snap.kind === "comment") {
        s.snapshot = null;
        zcComposerRenderComposer();
        zcComposerToast(zcComposerT("toast.authAutoSubmit", { login: who }));
        zcComposerSubmit(snap);   /* 重放连接条打开时冻结的快照恰一次 */
        return;
      }
      if (snap.kind === "react") {
        s.snapshot = null;
        if (zcComposerIdentityKey().indexOf("user:") !== 0) {
          /* 身份未并入：不重放（避免又回 not_connected），按已连接收口（connectedReady 口径：
             react 场景没有确认框，「请在确认框中继续」文案不适用），用户再点一次即可 */
          zcComposerRenderComposer();
          zcComposerToast(zcComposerT("toast.connectedReady", { login: who }));
          return;
        }
        zcComposerRenderComposer();
        zcComposerToast(zcComposerT("toast.authAutoSubmit", { login: who }));
        zcReactionsToggle(snap.target, snap.content);
        return;
      }
      if (snap.kind === "delete") zcComposerRenderDialog("delete");
      else zcComposerRenderDialog("confirm");   /* 编辑：确认框仍需快照（s.snapshot 未清） */
      zcComposerToast(zcComposerT("toast.connected", { login: who }));
    }
    /* ---------- 设备码授权（自动段）：start → 自动复制＋自动打开 → 轮询 → 收口 ---------- */
    function zcComposerOauthClearTimer() {
      var o = ZC_COMPOSER.oauth;
      if (o && o.timer != null) { clearTimeout(o.timer); o.timer = null; }
    }
    function zcComposerOauthStop() {
      var s = ZC_COMPOSER;
      var o = s.oauth;
      if (!o) return;
      zcComposerOauthClearTimer();
      if (o.phase === "pending") {
        try { ZC.api.oauth("cancel"); } catch (e) { /* 桥缺席：扩展侧会话按过期自愈 */ }
      }
      s.oauth = null;
    }
    function zcComposerOauthSchedule() {
      var s = ZC_COMPOSER;
      var o = s.oauth;
      if (!o || o.phase !== "pending" || o.timer != null) return;
      /* 轮询间隔页面侧夹紧 0.8–15 秒；扩展侧回包 interval 仍优先，缺省 5s */
      var delay = Math.max(800, Math.min(15000, o.interval > 0 ? o.interval : 5000));
      o.timer = setTimeout(function () {
        if (!s.oauth || s.oauth !== o) return;
        o.timer = null;
        zcComposerOauthPoll();
      }, delay);
    }
    function zcComposerOauthCopyCode(o) {
      var done = function () {
        var s = ZC_COMPOSER;
        if (s.oauth !== o || o.copied) return;
        o.copied = true;
        if (s.authShow) zcComposerRenderComposer();
      };
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          var pending = navigator.clipboard.writeText(o.userCode);
          if (pending && typeof pending.then === "function") {
            pending.then(done, function () { /* 写入失败：保持变体提示 */ });
            return;
          }
          done();
        }
      } catch (e) { /* 剪贴板不可用不连累流程 */ }
    }
    function zcComposerOauthOpen() {
      var o = ZC_COMPOSER.oauth;
      if (!o) return;
      var url = /^https:\/\/github\.com\/login\/device/.test(o.verificationUri) ? o.verificationUri : ZC_COMPOSER_OAUTH_DEVICE_URL;
      zcComposerOpenExternal(url);
    }
    /* gh 失败后的自动设备码段：start 成功即进 pending（重画授权条＋自动复制＋自动打开＋轮询） */
    function zcComposerOauthBegin(job) {
      var s = ZC_COMPOSER;
      zcComposerOauthStop();
      s.connecting = true;
      s.oauth = { phase: "starting", userCode: "", verificationUri: "", interval: 0, timer: null, copied: false, job: job };
      var pending;
      try {
        pending = ZC.api.oauth("start");
      } catch (e) {
        s.oauth = null;
        s.connecting = false;
        s.connectError = "unsupported";
        zcComposerRenderComposer();
        zcComposerToast(zcComposerT("connect.fail", { message: zcComposerErrorText("not_connected") }));
        zcComposerConnectSettle({ ok: false, code: "unsupported" });
        return;
      }
      pending.then(function (res) {
        if (!s.oauth || s.connectJob !== job || s.oauth.phase !== "starting") return;
        var data = res && res.ok && typeof res.data === "object" ? res.data : null;
        if (data && typeof data.userCode === "string" && data.userCode !== "") {
          var o = s.oauth;
          o.phase = "pending";
          o.userCode = data.userCode;
          o.verificationUri = typeof data.verificationUri === "string" ? data.verificationUri : "";
          o.interval = typeof data.interval === "number" && data.interval > 0 ? data.interval : 5000;
          zcComposerRenderComposer();
          zcComposerOauthCopyCode(o);   // 自动复制 userCode（best-effort）
          zcComposerOauthOpen();        // 自动打开设备页
          zcComposerOauthSchedule();
          return;
        }
        var code = res && typeof res.code === "string" ? res.code : "unknown";
        s.oauth = null;
        s.connecting = false;
        zcComposerToast(zcComposerT("oauth.failed"));
        zcComposerRenderComposer();
        zcComposerConnectSettle({ ok: false, code: code });
      }, function () {
        if (!s.oauth || s.connectJob !== job || s.oauth.phase !== "starting") return;
        s.oauth = null;
        s.connecting = false;
        zcComposerToast(zcComposerT("oauth.failed"));
        zcComposerRenderComposer();
        zcComposerConnectSettle({ ok: false, code: "network" });
      });
    }
    function zcComposerOauthPoll() {
      var s = ZC_COMPOSER;
      var o = s.oauth;
      if (!o || o.phase !== "pending") return;
      var pending;
      try {
        pending = ZC.api.oauth("poll");
      } catch (e) {
        zcComposerOauthSchedule();
        return;
      }
      pending.then(function (res) {
        if (!s.oauth || s.oauth !== o) return;
        var data = res && res.ok && typeof res.data === "object" ? res.data : null;
        if (data && data.ok === true && data.status === "pending") {
          if (typeof data.interval === "number" && data.interval > 0) o.interval = data.interval;
          zcComposerOauthSchedule();
          return;
        }
        if (data && data.ok === true && data.status === "authorized") {
          o.phase = "authorized";
          zcComposerOauthFinish(o, data);
          return;
        }
        var code = res && typeof res.code === "string" ? res.code : "unknown";
        if (code === "busy" || code === "network_error" || code === "timeout") {
          zcComposerOauthSchedule();
          return;
        }
        o.phase = "failed";
        zcComposerOauthFail(o, code);
      }, function () {
        if (!s.oauth || s.oauth !== o) return;
        zcComposerOauthSchedule();
      });
    }
    function zcComposerOauthFail(o, code) {
      var s = ZC_COMPOSER;
      zcComposerOauthClearTimer();
      s.oauth = null;
      zcComposerConnectSettle({ ok: false, code: code });
      zcComposerToast(zcComposerT("oauth.failed"));
      zcComposerRenderComposer();
    }
    function zcComposerOauthFinish(o, data) {
      var s = ZC_COMPOSER;
      zcComposerOauthClearTimer();
      s.oauth = null;
      zcComposerConnectSuccess(o.job, data);
    }
    function zcComposerOauthCopy() {
      var o = ZC_COMPOSER.oauth;
      if (!o || typeof o.userCode !== "string" || o.userCode === "") return;
      zcComposerOauthCopyCode(o);
      zcComposerOauthOpen();
    }
    /* 「取消」：停止设备码段——清钟、补 cancel、回未开始态（授权条保留可再点） */
    function zcComposerOauthCancel() {
      var s = ZC_COMPOSER;
      if (!s.oauth || s.oauth.phase !== "pending") return;
      zcComposerOauthStop();
      zcComposerConnectSettle({ ok: false, code: "cancelled" });
      zcComposerRenderComposer();
    }
    /* 未连接待发动作 → 内联授权条（冻结快照；toast 场景文案，参考 postMessage auth 分支同款） */
    function zcComposerEnterConnect(snapshot) {
      var s = ZC_COMPOSER;
      s.connectError = "";
      zcComposerRestoreDraft(snapshot, null);
      s.snapshot = snapshot;
      s.authShow = true;
      zcComposerRenderComposer();
      zcComposerToast(zcComposerConnectNeedText(snapshot));
    }
    /* ---------- unknown_outcome：先查再重试（保留；浮层仍在 #zc-dialog）---------- */
    function zcComposerEnterUnknown(snapshot, res) {
      var s = ZC_COMPOSER;
      s.unknown = { snapshot: snapshot, checking: false };
      zcComposerRestoreDraft(snapshot, res);
      s.snapshot = snapshot;
      zcComposerRenderDialog("unknown");
    }
    function zcComposerVerify() {
      var s = ZC_COMPOSER;
      var u = s.unknown;
      if (!u || u.checking || s.sending) return;
      var snap = u.snapshot;
      if (snap.kind === "edit" || snap.kind === "delete") { zcComposerManageLookup(snap); return; }
      u.checking = true;
      zcComposerRenderDialog("unknown");
      var pending;
      try {
        /* R2-A：话题链读回核对（community_topic_verify，按标题＋时间窗在最近 issues 里找）；
           评论链维持 community_comment_verify。两条都是只读链，绝不自动重发。 */
        pending = snap.kind === "topic"
          ? ZC.api.topicVerify({ title: snap.title, since: snap.since })
          : ZC.api.commentVerify({ issue: snap.issue, body: snap.body, since: snap.since });
      } catch (e) {
        u.checking = false;
        zcComposerRenderDialog("recheck");
        return;
      }
      pending.then(function (res) {
        u.checking = false;
        var data = res && res.ok ? res.data : null;
        if (data && data.posted === true && snap.kind === "topic") {
          zcComposerTopicVerified(snap, data);
          return;
        }
        if (data && data.posted === true) {
          var comment = data.comment && typeof data.comment === "object" ? data.comment : {};
          var url = typeof comment.html_url === "string" ? comment.html_url : null;
          s.unknown = null;
          s.snapshot = null;
          zcComposerCloseDialog();
          zcComposerCancelDraftTimer();
          if (zcComposerSnapshotOwned(snap)) {   /* FIX-015：换号后不删 B 名下草稿、不清 B 编辑器 */
            zcComposerDraftDrop(zcComposerSnapshotKeyOf(snap));
            s.draft.body = "";
            if (s.core && s.core.textarea) s.core.textarea.value = "";
          }
          zcComposerReflectDraft();
          zcComposerNotifyDetail("applyComment", {   /* 核对确认已发出：同样就地落地 */
            issue: typeof snap.issue === "number" ? snap.issue : null,
            id: typeof comment.id === "number" ? comment.id : null,
            body: typeof snap.body === "string" ? snap.body : "",
            htmlUrl: url
          });
          /* 写后联动（C6）：核对确认已发出的回复同样进弹幕道与列表 is-fresh */
          if (typeof snap.issue === "number") {
            zcComposerAfterReplyPosted(snap.issue, zcComposerTickerItem(
              snap.issue,
              typeof comment.id === "number" ? comment.id : null,
              typeof snap.body === "string" ? snap.body : "",
              url
            ));
          }
          zcComposerToast(zcComposerT("unknown.posted"),
            url ? { label: zcComposerT("toast.viewFloor"), fn: function () { zcComposerOpenExternal(url); } } : null);
          return;
        }
        if (data && data.posted === false) {
          s.unknown = null;
          s.snapshot = null;
          zcComposerCloseDialog();
          zcComposerToast(zcComposerT(snap.kind === "topic" ? "unknown.topicNotPosted" : "unknown.notPosted"));
          return;
        }
        zcComposerRenderDialog("recheck");
      }, function () {
        u.checking = false;
        zcComposerRenderDialog("recheck");
      });
    }
    /* 话题核对确认已发出（R2-A）：与话题链正常成功同口径收口——关浮层、清空话题草稿、
       列表 markFresh＋静默整仓刷新；toast 带核对回包里过白名单的 html_url 查看钮。
       不强制 ZC.select 切详情（用户浏览位置不被打断，列表刷新后自行点开）；number 取核对
       回包的正整数（服务端列表核对得出，不进任何拼装 URL——查看链接只用过白名单的 html_url）。 */
    function zcComposerTopicVerified(snap, data) {
      var s = ZC_COMPOSER;
      var topic = data && typeof data.topic === "object" && data.topic !== null ? data.topic : {};
      var number = typeof topic.number === "number" && isFinite(topic.number) && topic.number > 0 && topic.number % 1 === 0
        ? topic.number : null;
      var url = typeof topic.html_url === "string" ? topic.html_url : null;
      s.unknown = null;
      s.snapshot = null;
      zcComposerCloseDialog();
      zcComposerCancelDraftTimer();
      if (zcComposerSnapshotOwned(snap)) {   /* FIX-015：换号后不删 B 名下草稿、不清 B 编辑器 */
        zcComposerDraftDrop("new");
        s.draft.title = "";
        s.draft.body = "";
      }
      s.envChecked = true;
      s.dCat = "feedback";
      if (s.mode === "topic") zcComposerCloseDrawer(true);
      zcComposerReflectDraft();
      zcComposerRenderComposer();
      zcComposerToast(zcComposerT("toast.created", { number: number === null ? "?" : number }),
        url ? { label: zcComposerT("toast.viewTopic"), fn: function () { zcComposerOpenExternal(url); } } : null);
      if (number !== null) {
        if (ZC.list && typeof ZC.list.markFresh === "function") {
          try { ZC.list.markFresh(number); } catch (e) { /* 联动缺席不阻断 */ }
        }
        if (ZC.filters && typeof ZC.filters.reload === "function") {
          try { zcFgPriorityWrap(ZC.filters.reload({ refresh: true })); } catch (e) { /* 同上；FIX-007 写后优先在途（自动拍让位） */ }
        }
      }
    }
    /* T072 编辑／删除 unknown_outcome 先查（单条核对，读链；绝不自动重发） */
    function zcComposerManageLookup(snap) {
      var s = ZC_COMPOSER;
      var u = s.unknown;
      u.checking = true;
      zcComposerRenderDialog("unknown");
      var pending;
      try {
        pending = ZC.api.commentLookup(snap.commentId);
      } catch (e) {
        u.checking = false;
        zcComposerRenderDialog("recheck");
        return;
      }
      pending.then(function (res) {
        u.checking = false;
        var data = res && res.ok ? res.data : null;
        if (!data) { zcComposerRenderDialog("recheck"); return; }
        if (snap.kind === "delete") {
          if (data.exists === true) { zcComposerRenderDialog("deleteRetry"); return; }
          s.unknown = null;
          s.pendingDelete = null;
          zcComposerCloseDialog();
          zcComposerToast(zcComposerT("delete.done"));
          zcComposerNotifyDetail("applyDelete", snap.commentId);
          return;
        }
        if (data.exists !== true) {
          s.unknown = null;
          zcComposerCloseDialog();
          zcComposerExitEdit();
          zcComposerToast(zcComposerT("edit.notFound"));
          return;
        }
        var body = data.comment && typeof data.comment.body === "string" ? data.comment.body.trim() : null;
        var submitted = typeof snap.body === "string" ? snap.body.trim() : "";
        if (body !== null && body === submitted) {
          var updatedAt = data.comment && typeof data.comment.updatedAt === "string" ? data.comment.updatedAt : null;
          s.unknown = null;
          s.editing = null;
          s.replyBackup = null;
          s.draft.body = "";
          zcComposerReflectDraft();
          zcComposerRenderComposer();
          zcComposerCloseDialog();
          zcComposerToast(zcComposerT("edit.applied"));
          zcComposerNotifyDetail("applyEdit", { id: snap.commentId, body: body, updatedAt: updatedAt });
          return;
        }
        zcComposerRenderDialog("editRetry");
      }, function () {
        u.checking = false;
        zcComposerRenderDialog("recheck");
      });
    }
    /* ---------- 状态订阅（切帖／身份切换）---------- */
    function zcComposerOnState() {
      var s = ZC_COMPOSER;
      var identity = zcComposerIdentityKey();
      if (s.editing && identity !== s.identity) {
        zcComposerExitEdit();
      }
      if (identity !== s.identity) {
        /* FIX-015 账号隔离：换号（旧身份是 user:* 且新身份不同——含退出回 guest）时先清内存与
           编辑器里的旧账号草稿——宁可空草稿不可串身份（新身份的草稿回包失败也不残留旧账号内容）。
           guest→user:<login> 的连接成功不清（同一用户会话，规格钉死「草稿原样」）。 */
        var crossAccount = typeof s.identity === "string" && s.identity.indexOf("user:") === 0;
        s.identity = identity;
        zcComposerCancelDraftTimer();
        if (crossAccount) {
          s.draft.title = "";
          s.draft.body = "";
          zcComposerReflectDraft();
        }
        s.seenIssue = zcComposerIssue();
        if (s.mode !== "topic") zcComposerRenderComposer();
        zcComposerSyncMiniConnect();
        zcComposerLoadDraft();
        return;
      }
      var issue = zcComposerIssue();
      if (s.editing && issue !== s.editing.issue) zcComposerExitEdit();
      if (issue === s.seenIssue) { zcComposerSyncMiniConnect(); return; }
      var oldKey = s.seenIssue === null ? "new" : "issue:" + s.seenIssue;
      s.seenIssue = issue;
      if (s.mode === "topic") return;   /* 抽屉不被当前话题切换打断（草稿固定 new 键） */
      zcComposerCancelDraftTimer();
      if (s.draft.title !== "" || s.draft.body !== "") zcComposerPersistKey(oldKey);   /* 有未决内容才落盘（空内容不写空记录） */
      zcComposerRenderComposer();
      zcComposerLoadDraft();
    }
    /* ---------- 上传联动（63-upload 经此驱动反馈条／取当前编辑目标；全部防御式）---------- */
    function zcComposerActiveTextarea() {
      var s = ZC_COMPOSER;
      if (s.mode === "topic") return s.drawerCore && s.drawerCore.textarea ? s.drawerCore.textarea : null;
      return s.core && s.core.textarea && s.core.textarea.hidden !== true ? s.core.textarea : null;
    }
    function zcComposerActiveCore() {
      var s = ZC_COMPOSER;
      return s.mode === "topic" ? s.drawerCore : s.core;
    }
    function zcComposerFeedbackShow(state) {
      var core = zcComposerActiveCore();
      if (!core || !core.uploadBar) return false;
      var st = state && typeof state === "object" ? state : {};
      core.uploadBar.hidden = false;
      if (core.uploadText) core.uploadText.textContent = typeof st.text === "string" ? st.text : "";
      if (core.uploadConnect) core.uploadConnect.hidden = st.connect !== true;
      if (core.uploadFallback) core.uploadFallback.hidden = st.fallback !== true;
      if (core.uploadConfig) core.uploadConfig.hidden = st.configure !== true;
      if (core.uploadClose) core.uploadClose.hidden = st.closable !== true;
      return true;
    }
    function zcComposerFeedbackHide() {
      var core = zcComposerActiveCore();
      if (!core || !core.uploadBar) return false;
      core.uploadBar.hidden = true;
      return true;
    }
    /* ---------- 生命周期 ---------- */
    function zcComposerMountStyle() {
      if (ZC_COMPOSER.styleEl || !ZC_COMPOSER_CSS) return;
      var el = document.createElement("style");
      el.id = "zc-composer-style";
      el.textContent = ZC_COMPOSER_CSS;
      document.head.appendChild(el);
      ZC_COMPOSER.styleEl = el;
    }
    function zcComposerInit() {
      zcStrings(ZC_COMPOSER_STRINGS);
      if (typeof ZC.state.currentIssue !== "number") ZC.state.currentIssue = null;
      ZC.composer = {
        /* 页头「新话题」钮唯一入口（IMP-G2 消费）：抽屉已开＝再点关闭（参考 C41 同款），返回
           开关后的状态（true＝现在是开的、false＝刚关上或没开成） */
        openNewTopic: function () {
          if (ZC_COMPOSER.mode === "topic") { zcComposerCloseDrawer(); return false; }
          return zcComposerOpenDrawer(null);
        },
        /* 当前编辑面："topic"（抽屉）｜"reply"（回复编辑器，含未选话题的留言板形态）——供页头
           「新话题」钮做再点关闭的激活态判断（IMP-G2 消费） */
        mode: function () { return ZC_COMPOSER.mode === "topic" ? "topic" : "reply"; },
        /* 写入在途（B1 增补）：自动同步据此跳过当拍（68-fg-sync 消费；函数／布尔双形状鸭子读） */
        sending: function () { return ZC_COMPOSER.sending === true; },
        /* 敏感串探测（前端 SENSITIVE_RE 同款；快捷弹幕等外部写入链复用） */
        sensitive: zcComposerSensitive,
        /* 全局 toast 单条制（text, action?{label, fn}；2600／带动作 5000ms；120 字码点截断）——
           弹幕／页头同步等跨模块提示统一走这里，类与时长本模块管、全局样式归 12-css-chrome */
        toast: zcComposerToast,
        /* 快捷建话题行重渲染（54-list 在左列建好／挂回宿主 #zc-quick-topic 后调用，把行从回退槽迁进宿主） */
        renderQuick: zcComposerRenderQuick,
        /* 连接流程唯一对外入口（gh 优先，失败自动转设备码；授权条承载）；snapshotOrNull，
           可带 onDone(res)（补发成功后恰一次回调写回执）；结算 {ok, code?, login?}；
           重入返回在途 Promise（我的参与游客面板／限流卡同走这里） */
        connect: zcComposerConnect,
        /* 兜底外跳 URL 双重校验（本仓 issues/<n>、issues/new 与仅含 title／body 的 issues/new?…） */
        fallbackUrlOk: zcComposerFallbackUrlOk,
        identityKey: zcComposerIdentityKey,
        quote: zcComposerQuote,
        /* 接话 @作者（详情评论行按钮）：mention 前置到草稿开头、光标落 mention 之后并聚焦（参考
           focusReplyAt 同款）；形状不符静默 false */
        mention: zcComposerMention,
        reactions: {
          state: function () { return ZC_REACTIONS.table; },
          load: zcReactionsLoad,
          toggle: zcReactionsToggle,
          on: zcReactionsOn,
          off: zcReactionsOff
        },
        /* 分类与环境信息（模板体系已随「分类只记状态」裁撤；kinds＝分类三项，env* 是纯函数供测试对表。
           envParts（B2 增补）：环境三元组 {plugin, zcode, os} 的唯一拼装入口，供提交 PR 抽屉等
           外部写入链先取 parts 再过 envAppend／envSignatureFrom，不在分片外重拼 navigator 探测。 */
        templates: {
          kinds: ZC_COMPOSER_TEMPLATES.slice(),
          envPlatform: zcComposerEnvPlatform,
          envOsFrom: zcComposerEnvOsFrom,
          envZcodeVersion: zcComposerEnvZcodeVersion,
          envLabelFrom: zcComposerEnvLabelFrom,
          envSignatureFrom: zcComposerEnvSignatureFrom,
          envAppend: zcComposerEnvAppend,
          envParts: zcComposerEnvParts
        },
        getDraft: function () { return { title: ZC_COMPOSER.draft.title, body: ZC_COMPOSER.draft.body }; },
        setDraft: function (d) {
          if (d && typeof d === "object") {
            if (typeof d.title === "string") ZC_COMPOSER.draft.title = d.title;
            if (typeof d.body === "string") ZC_COMPOSER.draft.body = d.body;
          }
          zcComposerReflectDraft();
          return ZC.composer.getDraft();
        },
        clearDraft: function () {
          ZC_COMPOSER.draft.title = "";
          ZC_COMPOSER.draft.body = "";
          zcComposerReflectDraft();
          return ZC.composer.getDraft();
        },
        openCommentEdit: zcComposerOpenCommentEdit,
        openCommentDelete: zcComposerOpenCommentDelete,
        exitEdit: zcComposerExitEdit,
        manageState: function () {
          var s = ZC_COMPOSER;
          return {
            editing: s.editing ? Object.assign({}, s.editing) : null,
            pendingDelete: s.pendingDelete ? Object.assign({}, s.pendingDelete) : null
          };
        },
        /* 上传联动（63-upload 消费；upload 模块 init 早于 composer，但调用都发生在双方挂载后） */
        activeTextarea: zcComposerActiveTextarea,
        openInsertMedia: zcComposerOpenInsertMedia,
        feedback: { show: zcComposerFeedbackShow, hide: zcComposerFeedbackHide }
      };
    }
    function zcComposerMount() {
      var s = ZC_COMPOSER;
      zcComposerMountStyle();
      s.identity = zcComposerIdentityKey();
      zcComposerRenderQuick();
      zcComposerRenderComposer();
      var host = document.getElementById("zc-dialog");
      if (host) zcComposerTrack(host, "keydown", zcComposerDialogKeydown);
      var compHost = document.getElementById("zc-composer");
      if (compHost) {
        /* 页面内按键不出编辑器区（不触发宿主聊天快捷键）：容器级 keydown 截停（挂一次，随容器活到 unmount） */
        zcComposerTrack(compHost, "keydown", function (ev) {
          if (ev && ev.stopPropagation && ev.target && ev.target !== compHost) ev.stopPropagation();
        });
      }
      /* 拖高全局 move/up（常态空转；unmount 统一摘除） */
      zcComposerTrack(document, "mousemove", zcComposerGripMove);
      zcComposerTrack(document, "mouseup", zcComposerGripUp);
      s.seenIssue = zcComposerIssue();
      s.unsub = zcOnState(zcComposerOnState);
      /* 详情标题到位后就地刷新占位（参考 formatComposerPlaceholder 的标题进占位；不整版重渲染） */
      s.unsubDetail = (typeof ZC.detail === "object" && ZC.detail !== null && typeof ZC.detail.onRender === "function")
        ? ZC.detail.onRender(function (info) {
            var topic = info && typeof info === "object" ? info.topic : null;
            s.detailTitle = topic && typeof topic.title === "string" ? topic.title : "";
            var core = s.core;
            if (core && core.textarea) core.textarea.setAttribute("placeholder", zcComposerPlaceholder(zcComposerIssue()));
          })
        : null;
      zcComposerLoadDraft();
    }
    function zcComposerUnmount() {
      var s = ZC_COMPOSER;
      if (s.unsub) { s.unsub(); s.unsub = null; }
      if (s.unsubDetail) { s.unsubDetail(); s.unsubDetail = null; }
      s.listeners.forEach(function (entry) {
        entry.node.removeEventListener(entry.type, entry.fn);
      });
      s.listeners = [];
      zcComposerToastClearTimers();   /* 显示／收起／到期三只 toast 钟一并清 */
      zcComposerCancelDraftTimer();
      zcComposerConnectAbort();       /* 在途连接流程按 cancelled 结算；设备码清钟＋未决会话补 cancel */
      zcComposerOauthStop();          /* 兜底：无在途任务但会话对象残留时也清干净 */
      s.draftGen += 1;
      s.identity = "guest";
      zcComposerGripUp();             /* 拖拽态强制收尾（移除全局光标类） */
      var quick = document.getElementById("zc-quick");
      if (quick) zcClear(quick);
      var quickTopic = document.getElementById("zc-quick-topic");
      if (quickTopic) zcClear(quickTopic);
      var comp = document.getElementById("zc-composer");
      if (comp) zcClear(comp);
      var host = document.getElementById("zc-dialog");
      if (host) { host.hidden = true; zcClear(host); }
      var toast = document.getElementById("zc-toast");
      if (toast) { toast.hidden = true; zcClear(toast); }
      if (s.styleEl && s.styleEl.parentNode) s.styleEl.parentNode.removeChild(s.styleEl);
      s.styleEl = null;
      s.mode = null;
      s.composing = false;
      s.sending = false;
      s.connecting = false;
      s.connectError = "";
      s.connectJob = null;
      s.oauth = null;
      s.authShow = false;
      s.snapshot = null;
      s.unknown = null;
      s.dialogState = null;
      s.seenIssue = null;
      s.height = ZC_COMPOSER_DEFAULT_HEIGHT;
      s.expanded = false;
      s.dragging = false;
      s.dCat = "feedback";
      s.draft.title = "";
      s.draft.body = "";
      ZC_REACTIONS.table = {};
      ZC_REACTIONS.pending = {};
      ZC_REACTIONS.gens = {};
      ZC_REACTIONS.subs = [];
      s.quickEl = null; s.quickStartEl = null; s.quickFullEl = null;
      s.core = null; s.drawerCore = null;
      s.dTitleEl = null; s.dEnvEl = null; s.dEnvPreviewEl = null; s.dPublishEl = null; s.dCatEl = null; s.gripEl = null;
      s.publishEl = null; s.miniConnectEl = null;
      s.envChecked = true;
      s.editing = null;
      s.pendingDelete = null;
      s.replyBackup = null;
      s.dialogDeleteEl = null;
      s.dialogPublishEl = null;
      s.dialogCancelEl = null;
      s.editPendingBody = null;
    }
    ZC.register("composer", { init: zcComposerInit, mount: zcComposerMount, unmount: zcComposerUnmount });
