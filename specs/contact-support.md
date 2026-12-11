# 联系与支持弹窗（v652）

设置底栏入口「联系与支持」（`.zu-settings-contact`，沿用旧「联系我」类名以保宿主夹具与既有点击链）打开**单个** body 级弹窗：复用 `openMpShell` 通用壳（`.zu-mp-ov` + `.zu-mp-modal`，加 `.zu-cs-ov` 装专属样式），实现在 09 分片 `openContactSupportModal()`；样式在 06 分片 `.zu-cs-*` 段；二维码资产在新分片 `05-contact-support-assets.js`。取代 v342 的「联系我」图床直链弹窗——旧 `http://qiniu.tanranran.cn/wechat.webp` 远程依赖与 `.zu-ct-*` 体系整体移除，弹窗从此纯本地零联网（⚙「关于数据」联网边界声明同步）。

> 12-06 用户拍板（v652 定稿）：**单视图**——无放大态、无保存链、无「查看标准码」切换；196px 普通态即可扫；底部「开源不易，感谢有你 / 自愿支持，不影响任何功能」致谢区一并去除。早期草稿的放大/保存设计作废，本文件为唯一现行口径。

## 1. 布局与视觉

- 桌面弹窗 520 CSS px（含边框）、`max-width: calc(100vw - 32px)`、内边距 20px、圆角 12px（壳基座）；双卡等宽等高、间距 16px、卡片圆角 8px、边框 1px、背景 `--zu-ui-c-surface-hover`。
- 结构：标题「联系与支持」+ 副标题「欢迎交流使用体验，感谢每一份对开源项目的支持。」；左卡「联系我 / 微信扫码 · 交流与建议」（对话气泡图标，绿 `c-success` 系），右卡「打赏我 / 微信扫码 · 请作者喝杯咖啡」（咖啡杯图标，暖金 `c-warning` 系）。无底部致谢区。
- 二维码 196×196 CSS px（49 模块 × 4px 含 4 模块安静区），`object-fit: contain` 正方形不变形；透明底艺术码直接继承均匀卡片背景，无白底板、无 CSS 反相/滤镜；图片纯静态展示（无按钮包裹、无点击行为）。
- 窄可用宽度（视口 ≤460px）自动单列；短屏靠壳 `max-height: calc(100vh - 74px)`（视口留 16px 上下边；壳是 content-box，帽连 40px 内边距与 2px 边框一起扣）＋内容容器 `.zu-cs-overview` 内部纵向滚动（v697）；内容装得下时不出滚动条；无横向滚动。
- 颜色全走语义 Token；图标强调色 `var(--zu-ui-c-success,…,#3ccf9a)` / `var(--zu-ui-c-warning,…,#e0ae76)`（与二维码主题色同族，浅色随宿主变量翻转，回退为设计稿深色值；GOLD_FORMS 已登记）。

## 2. 资产（严格）

- 六张 PNG 以构建期内嵌 data URI 随 overlay.js 分发（分片约 165KB）：`{contact,support}-art-{dark,light}.png`（透明底艺术码，默认按宿主主题 `themeDark` 取对应版本）+ `{contact,support}-standard.png`（不透明白底黑白标准码：仅作加载失败降级）。SVG 源不进运行时。
- 资产来源：contact 三张为维护者提供的工作包 `assets/qr`（payload `https://u.wechat.com/EIg1VB_D-bOgyUCDrrKuqhE?s=3`，离线解码 324/324）；support 三张为 2026-12-11 维护者换新微信收款码后的**原地重生成**（payload `https://payapp.wechatpay.cn/sjt/qr/AQFbKTZRdIPcT7xzW_9GJg2N`）——沿用同一设计系统（v6-41 模块、980×980、4 模块透明安静区、透明底单色艺术码＋居中杯形 logo、白底黑白标准码），纠错级 H→Q（新 payload 59 字节超 v6-H 容量 1 码字；Q 级纠错对该 7×7 logo 区掏空余量仍足），cv2 离线解码 7/7：全尺寸＋196px 展示尺寸、深色码反相预处理。字节 SHA-256 逐个钉死在 `tests/test_contact_qr_assets.py`（MANIFEST_SHA256）；深色码为亮模块/暗背景反色极性，离线反相预处理解码不等于微信实机可扫——实机验收见 §5。严禁改 payload、重绘或换远程图床；payload 原文不得进入运行时字符串。
- 弹窗展示零网络请求；不触发 `wxp://` 协议；不暴露可点击链接。

## 3. 交互与状态机

```
Closed → Overview（入口点击/键盘）；Overview → Closed（✕ / Esc / 遮罩 / 设置销毁）
每卡资源链：LoadingArt → ArtReady；art 失败 → 同类型 LoadingStandard → StandardReady（自动降级一次）；
standard 再失败 → Failed（占位「二维码暂不可用 / 重试」）；Retry → 新 attempt 重取艺术码
```

- 单视图无放大态：二维码图片纯静态展示；壳的 Esc（捕获相 preventDefault+stopPropagation 截胡面板层）、遮罩 mousedown、✕ 关闭行为全部沿用 `openMpShell` 原协议（本轮零壳改动）。
- 失败降级不循环、不跨卡替换；失败经 live region（`role=status`）播报，恢复后清空。标准码仅供故障降级，不提供用户显式切换入口（用户拍板移除）。
- 生命周期令牌 = `gen`（弹窗代际：关壳/主题换装递增）× `cardAttempt`（每卡尝试序号）× `img.isConnected`；全部异步 load/error 回调先核验再动 DOM，关闭后的回调零副作用。
- 焦点：打开聚焦可见关闭钮；Tab/Shift+Tab 在弹窗内循环（捕获相监听）；关闭经 `mpWaiters` 还焦入口按钮（入口不在场不还焦）。重复打开 no-op 并聚焦当前弹窗。
- 主题换装：包装 `mpModalThemeSync` 追加执行——艺术码重取当前主题资源并递增 `gen` 作废旧回调；标准码选择保持。深浅色切换只换资源选择，不做 CSS 反相。
- 状态不持久化、不写配置；无新增定时器、监听随关壳清理。

## 4. 安全与兼容边界

- 不新增生产依赖、IPC、定时器、遥测或持久化；尊重宿主 CSP；UI 字符串全部静态 `L()` 双语，无动态数据进入 innerHTML。
- 分片 `05-contact-support-assets.js` 顶层零副作用（纯 var 声明）；拼接分片计数按基线顺延（rebase 后以 `test_plugin_package.py` 为准）。
- 新增 ZU_ICONS：`chat` / `coffee`（24×24 线性，取自设计原型稿）。

## 5. 验收状态

- 自动化：`tests/overlay-contact-support.test.cjs`（开闭/降级/重试/主题/竞态/焦点循环/单视图移除断言）、`tests/test_contact_qr_assets.py`（字节身份 + 安全区透明度 + 标准码不透明度）、`tests/overlay-settings.test.cjs`（入口文案/分发/源码契约）。
- 实机（真机 CDP 截图 + 离线解码、视口矩阵）已完成一轮（v650 草稿形态）；**iOS/Android 微信实扫**（深浅艺术码，深色为反色极性）由维护者实机核验，不付款；深色码若微信不可扫，以失败降级链兜底，不得宣称离线解码等同实机可扫。

## 6. 名单导航（v685）

弹窗底部新增一枚静态单行导航「查看支持者名单 › / View supporters」（`.zu-cs-supnav`），点击经单层互切协议切至鸣谢名单弹窗（切换先清理本弹窗的 `mpWaiters`/焦点 trap/主题同步再挂新视图，见 specs/supporters.md §1）。仅此一行：二维码资产、payload、hash、艺术码/标准码降级链、单视图纪律、焦点循环与主题换装全部零改动；该导航是纯静态入口——不读名单、不发请求、不显示可能过时的人数。名单未就绪或 UNAVAILABLE 也不影响本弹窗与该导航的存在；返回语义统一走名单弹窗侧的「查看二维码」入口，本弹窗不记录链路状态。
