# specs/pc4-ui.md — 四区 UI、实验室与交互（PC4 Beta）

状态：已实现（05-pet-center-ui 四区 hub、05-pet-ui-companion、05-pet-lab-ui、05-pet-env-ui、05-pet-menu-ui、05-pet-config-core）。取代 specs/smart-pet-center-ui.md 与旧「互动设置/动画预览」页（X12）。

## 1. 四区（唯一可编辑权威）

顺序 伙伴 / 陪伴 / 环境 / 实验室；默认伙伴页；Tab 与滚动位置保存在 UI session，面板关开不重复挂载。设置只有一处可编辑权威（V2 doc，经 05-pet-config-core 的草稿/CAS 管道写 `pet-lib-pc4-patch`）；其余区域只读摘要或快捷动作（同一配置）。

- **伙伴**：上场状态/主伙伴/下场（roster patch）、搜索筛选添加（素材库安装沿既有安全链）、卡片进详情（六人格 preset、自由 AI 人设 ≤2000 码点、睡姿独立于梦话档）、手动聊天配置（local/follow/fixed 三态；fixed 三键一次原子 patch；已保存模型不在白名单 → 「已保存模型不可用」+改用本地；能力缺失显真实原因，本地恒可用）。
- **陪伴**：四预设卡（profile-patches 逐字，一次原子 patch，绝不写权限/城市/阵容/人设/DND/睡姿/物理；选中态按字段精确推导否则「自定义」）、工作五档、闲聊 off/normal/lively/custom（n..n+3 文案）、梗模式、任务文本授权（只本地分类/不上传/撤权即失效）、四关怀（总开关下细项 disabled 保留值）、睡眠/梦话/睡姿、免打扰（起止相同不提交+提示）、额度/系统通知细项。
- **环境**：停放/尺寸/昼夜像素摆件开关（v729 起摆件本体为 05-pixel-mascot 独立 DOM 道具链，面板只留开关）+ 天气全态（无城市默认/授权门/同名候选/清空撤权/scope/七场景预览轮播/归属链接/聊天天气授权唯一实例）。规格见 specs/pc4-weather.md。
- **实验室**：常驻「模拟」标识；18 场景（工作五档/终态/四关怀/睡眠/七类天气 fixtures/梗/手动/余额/物理）+时间快进+事件回放+reset；自建假时钟引擎（时间/随机全注入）+stage 沙盒注入；**隔离铁律**：零真实网络/模型/系统通知/配置写（测试对注入桩断言全 0）；退出全量 dispose。

## 2. 配置管道（05-pet-config-core）

草稿意图层（扁平点路径、危险段拒）→ patch 只含与权威文档的差异 → CAS 提交（expectedRevision）：conflict 采纳权威+意图保留自动重试一次；invalid 剔非法键并回填；protocol_mismatch 透传 restartRequired（UI 显「需完全重启」）；config push 只更新非编辑字段（不覆盖草稿）；保存失败回显权威数据。含点身份键（pets.<key>.field）按主进程同款正则解析。

## 3. 右键菜单与快捷键（D5 清单）

聊天(T)、说句话、播放动画（二级：日常/工作/梗/睡眠）、额度、查询天气、睡觉/醒来(S)、暂停/恢复陪伴、回到原位、重载配置、设置、设为主伙伴、下场。无 IP、无碎碎念、无独立梗一级项。睡眠中禁用 chat/say/anim/quota/weather（附原因），唤醒/管理项可用。快捷键门（zuPetMenuKeyGate）：合法焦点/悬停 + 非输入/contentEditable + 非 IME + 无模态才触发，不碰事件对象（绝不吞宿主按键）。菜单 onClose 每条关闭路径同步。

## 4. 气泡与舞台（05-pet-companion-stage）

单舞台 ≤1 气泡（同槽顶替：旧撤 DOM 不改已 displayed 结论）；两行=真实状态标签（role=status，事实词表）+装饰短句（aria-hidden）；textContent 赋值防 XSS；锚定头部 ~6px、max-width 260px、两行截断、视口夹紧、不遮输入/审批框；showBubble 同步挂载、下一 pump 结算 displayed 并推 recentRing（≤20）；无语料/顶替/TTL/取消 → dropped 不推环；禁 setTimeout（全部 pump 驱动）；Token 包装走既有注册形态零新增棘轮指纹。semanticId→语料映射：work:<phase> 同名、terminal:success|error→work/success|error、idle→daily/idle、greeting/dream 同名不钉 subtype、care:<kind>→care/同名（lateNight→latenight）、meme:<id> 经 MEMES 校验、未知 dropped。真实状态与模拟标识严格区分（实验室绝不冒充真实状态）。

## 5. 验证

六区测试 83 例（pc4-dom 共享夹具）+邻域 567 例；token-wraps 棘轮与 UI 一致性 0 新违规；计时器棘轮（overlay-lifecycle）只降不升。真机走查清单（P8）：深浅主题、390px 窄窗、125%/150%、中英文、键盘焦点流、Esc、指针穿透、reduced motion、预设/CAS 冲突路径、实验室隔离。
