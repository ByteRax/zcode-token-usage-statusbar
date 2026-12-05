# 状态轮播扩展词包（远程下载 + 手动导入）

v524（2026-12-01）。规则 30（specs/perf-lag-reduction.md）把内置词包瘦身到仅 `coding` 一包后，其余 15 个退役包与瘦身前完整版 `coding`（归档 id `coding-full`，共 16 包）经本规格的通道按需装载：**默认远程下载，失败或离线时 ⚙ 面板手动导入**。数据不入 bundle（`overlay.js` 体积不回升），装载后与内置包同权。

## 数据源与获取

> 词包内容的日常更新与管理流程见 [docs/maintaining.md](../docs/maintaining.md#状态轮播扩展词包维护)。

- 源文件：仓库 `docs/rotator-packs/extra-packs.json`（纯 JSON 文档资料，不进分发清单、不进插件 ZIP、不进运行目录，Python 侧不读取）。
- 下载链（按序尝试，任一成功即止；顺序按 2026-12-01 本机实测时延排）：GitCode Gitee 兼容 raw API（`api/v5/repos/…/raw/…?ref=main`，仓库既有镜像、匿名 200 实测 0.7s；匿名调用走共享额度，用光 429 即快速落到下家）→ jsDelivr 主线（cdn）→ gcore → fastly → GitHub raw 原源。全部匿名 GET 同一份公开静态 JSON；**不发送任何用户数据**（无 cookie、无遥测；GitCode raw URL 带公开 `ref=main` 查询参数）。注意 `raw.gitcode.com` 匿名返回 HTML 壳（实测 403），不可用作源。
- 时机：仅在本代脚本求值（注入/热重载/导航）时惰性检查，**零定时器**。localStorage 缓存（`zusage3.rotatorExtra`）距今不足 1 天（`ZU_ROTATOR_EXTRA_TTL_MS`，2026-12-06 由 7 天调短）则不发请求；import 来源的缓存永不被远程覆盖、也不再自动下载。
- 失败语义：全部源失败或形状校验不过 → 静默保留旧缓存，下次注入重试；并在 `zusage3.rotatorExtraFail` 落单条失败标记（`{v,at,msg}`，msg 为末次失败的短消息），状态行显示「自动下载失败：<原因>」帮助定性（网络不通 / HTTP 4xx / payload 变形），成功装载即清。超时 10s（AbortController），多源串行回退。
- **响应体体积帽 `ZU_ROTATOR_EXTRA_MAX_BYTES`（8 MB，与导入链的文件帽同值）**：这是渲染端首条外链，被劫持或故障的 CDN 返回数百 MB 时不能整体读进内存再 parse。`zuRotReadCapped` 三层：①`Content-Length` 头可解析且超帽 → 不读体直接拒；②响应带 `body.getReader()` → 流式读、累计超帽即 `abort()`；③既无头也无流（旧运行时 / 桩）→ `text()` 后按 UTF-8 字节数兜底拒收。超帽按当次失败处理（走下一源，全部超帽落失败标记 `payload too large`），帽内照常装载。
- 渲染端 `fetch` 若被宿主 CSP 拦截：与网络失败同路径静默降级，导入按钮不受影响。

## 校验（防手改/防上游被污染）

`zuRotValidExtraPack`（04 数据分片，纯函数）逐包校验，**单条不合法整包拒收**（与归档逐字锁同严格度）：

- `id`：`/^[a-z0-9][a-z0-9-]{0,63}$/`，撞**内置** id 整包拒收（内置优先；校验只对内置 id 快照判碰撞——缓存读回与远程到达会撞上本代已登记的扩展包自身，动态去重归登记层）。
- `label`：`{zh,en}` 均非空字符串且 ≤120 字符。
- `phrases`：locale 键 ⊆ `{zh,en}`（zh-only 合法），相键 ⊆ `{thinking,running,long}`，每相非空数组；条目为字符串（1–500 字符）或 `{text, weight}`（weight 有限数 0<w≤100）。
- 体量帽：单包 ≤4000 条；单次装载集合 ≤64 包（`zuRotValidExtraPackSet` 去重）。

## 登记与启用

- `zuRotRegisterExtraPacks` 把通过校验的包登记进 `ZU_ROTATOR_PACK_BY_ID` / `ZU_ROTATOR_PACK_META`（尾部追加，条目带 `ext:true` 标记），`ZU_ROTATOR_EXTRA_PACKS` 收录同引用对象；幂等语义（2026-12-06 收紧）：同引用回放（sticky 粘性 / 重复导入同批）跳过，**同 id 新数据对象换引用替换**——此前按 id 跳过会让 boot gate 先登记的旧 store（离线兜底路径）把 fetch 到的新数据永久锁死，只有导航冷启动才解脱。词池合并、清单渲染、查看弹框均实时读登记表，替换即生效；替换分支按 id 回写 `ZU_ROTATOR_PACK_META` 的 zh/en 标签（同 id 仅 label 变化也触发替换，如 coding-full 改名），清单与弹框标题本代内即显新名；防重复环存已选文本、不持包对象引用，无下游失效面。
- 词池合并（`getMergedPhrasePool`）、⚙ 词包清单、防重复洗牌袋、查看弹框均按 id 经既有路径消费，**无新消费代码**。
- 启用语义完全沿用既有规则：全新安装默认启用 META 全集（含扩展包）；`enabledPacks` 清洗丢弃未知 id；`knownPackIds` 一次性补开——远程包首次到达即默认开启并落盘，用户显式取消后永不补回；显式空数组保持为空。
- 缓存分层：`window.__zusageExtraPacksSticky` 跨代际粘性（热重载不重下、不重登记）；`zusage3.rotatorExtra` 跨会话持久（`{v:1, at, src:"remote"|"import", packs:[...]}`，读取时重新过校验）。

## ⚙ 面板

- 词包清单每包条数徽标与「查看」弹框**同口径**（`zuRotPackUniqueTexts`：三相合并去重、仅字符串条目——`{text,weight}` 加权条目与弹框既有行为一致不列）。2026-12-06 前徽标为三相直加，chairman-mao 这类「三相同文」包会显 1374 而查看显 458，用户困惑，改为恒等。
- 「导入词包 JSON」按钮放「场景预设」行内、「全选词包」之前（用户布局，2026-12-01），隐藏 `<input type=file accept=".json">` 紧随其后；读取文本后过同一校验（接受 `{packs:[...]}` 归档格式或裸数组）、按 import 来源写缓存并登记。词包清单尾部保留状态行：未载入时显示「未载入」或失败原因，载入后显示「已载入 N 个扩展词包（远程/导入）」。
- 包到达时若面板开着，词包清单与状态行原地刷新（`zuRotRefreshPackGrid`，无整面板重渲染）；面板关着则下次打开自然呈现。
- 导入文件逐包过校验：单包内任一条目不合法整包拒收；集合层不合法成员（含撞内置 id）静默丢弃，合法成员照常装载并显示「已导入 N 个扩展词包」；不给逐包错误列表（保持最小实现）。超大文件（>8MB）与读取失败按拒收处理。

## 边界与已知取舍

- fetch 是渲染端首条外链（此前插件渲染端零网络）：真机 CSP 行为待验收；被拦即走导入兜底，无降级风暴。**若真机证实 CSP/网络全面拦截渲染端 fetch，升级路径已勘察**：部署版 inject-main 的推送去重是字段白名单（`REV_FIELDS`），未知快照字段原样透传——把 zusage.py（热文件）加 12h 拉取 + 运行目录缓存 + 快照顶层 `extra_packs` 字段（渲染端优先采用），并把 `"extra_packs"` 加进 inject-main `REV_FIELDS` 与渲染端 `zuSnapRef`（一处冷文件改动、完全重启一次）即得带 rev 去重的宿主下发通道；不做常驻无去重大字段透传（260KB/帧不可接受）。
- 热重载竞态：下载完成跨代际时，新代可能错过当次登记（已写 localStorage，下次注入生效）；不做中途重扫钩子。
- 导入集不自动覆盖、不被远程覆盖；「重新下载」按钮刻意不做（无直达 Python/主进程的既有通道，避免为它开桥动作/冷文件；TTL 过期下次注入自动查新）。
- CLI / MCP / `/usage` stdout 契约不涉及本功能（纯渲染端）；不新增定时器、监听器、子进程；fetch 的超时定时器结算即清并 `unref`。
- 测试：`tests/overlay-status-rotator.test.cjs`（校验/登记/补开/导入/下载链/TTL/面板刷新，fetch 以桩注入）。
