# 鸣谢与支持（Supporters 名单）

设置底栏新增「鸣谢与支持 / Supporters」按钮（在「联系与支持」之后、「反馈问题」之前），点开独立 520px 弹窗按需拉取公开支持者名单。真实感谢每一位愿意公开署名的支持者，同时把边界钉死：P0 不显示等级、支付身份、头像远链、留言、排行榜、独占功能，不做支付系统与后台服务；金额为 v912 起的逐人授权可选字段（§2/§4），其余支付信息仍不入库；所有人数均指公开条目数，不代表全部打赏者。产品原型与工作包见 `/Users/hmey/Downloads/RaxBox-Supporters-Goal`（不入库），本文件是仓库内唯一现行口径。

## 1. 入口与交互

- 底栏沿用 `.zu-settings-foot` 现有 flex-wrap 与间距，新增普通按钮与相邻同层级，不做醒目主按钮；320–460px 允许自然换行，原 feedback live status 与重启按钮（能力控制）零改动。
- 弹窗复用 `openMpShell` 通用壳（`.zu-mp-ov` + `.zu-mp-modal` + `.zu-sup-ov` 专属样式），目标 520px（含边框）、`max-width: calc(100vw - 32px)`、`max-height: 76vh` 内部纵滚，与 v652 contact 弹窗同壳同协议。标题行为纯文本「鸣谢与支持 / Supporters」+ 关闭钮；正文先感谢一句，再「支持者名单 · 共 N 位」（仅有效名单时显示 N）与刷新控件（明确 aria-label）。
- 名单行：32px 文字首字头像（稳定色映射、低饱和语义双主题色，首字按 grapheme 切分，`Intl.Segmenter` 不可用回退 `Array.from`）+ 名称（≤2 行折行，title 保全名）+ 可选月份 YYYY.MM；v912 起授权金额与月份同行显示为「2026.12.29 · ¥20.00」（无月份则单独成行，title 同步追加，不增卡片行高），非正数/非数值渲染端兜底不显；匿名行统一心形图标 + 「匿名支持者」，不暴露 id。默认按公开 month 降序、无月靠后、同月按 id 稳定排序；名单区最多完整六行（行高 96px）、超出仅名单区独立滚动（v913 起，原三行 78px）；1–9 全显，10–30 原地展开/收起（恢复焦点），31+ 同弹窗内完整视图搜索/月份筛选/每页 24 项，默认仍 9 条；首屏节点预算 9 行，1000 条时每页 24 行封顶。
- 九态视图（优先级从新到旧回退）：LOADING / READY / EMPTY / REFRESHING / STALE / ERROR / OFFLINE_DISABLED / UNAVAILABLE / NO_MATCH。空名单是有效状态（「暂无公开支持者名单」，不是 0 人占位）；查询无命中是 NO_MATCH（不误报无人支持）；老主进程无 `supporters-get` action 时 UNAVAILABLE（「当前版本暂不支持」，二维码等原功能不受影响）；非桌面宿主按 capability 不显示入口。
- 单层互切与链路状态：Settings → Supporters、Settings → Contact（弹窗底部新增静态导航「查看支持者名单 ›」）、Supporters ⇄ Contact 双向单层切换，任何时刻只有一个遮罩；切换先清理旧 view 的 `mpWaiters`/焦点 trap/主题同步，再原子挂新视图；Esc/✕/遮罩始终关闭当前弹窗并还焦最初底栏触发器，不自动回开上一弹窗。链路（来源入口、展开/分页状态）仅存活于本次弹窗代际，关闭/换装/换代即清，不持久化。焦点协议沿用壳现有捕获相 Tab 循环（含 input/select）与重复打开 no-op 聚焦现值。

## 2. 数据契约（严格 v1）

JSON Schema 2020-12 版本见工作包 `contracts/supporters.schema.json`；语义以本节与 `scripts/manage_supporters.py` 的 `validate()` 为准。

- 根键恰好 `{schemaVersion, revision, updatedAt, supporters}`；`schemaVersion===1`；`revision` 为 0..9007199254740991 的安全整数，0 专属空名单种子（非空名单必须 ≥1）；`updatedAt` 匹配 `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$` 且 ≤ 主进程当前 UTC+5min；`supporters` 数组 ≤1000 行。
- 行键：`{id, anonymous, name, month}` 为基，具名行可另带可选 `avatar`（v690，URL 白名单见 §3）与可选 `amount`（v912）；id 为 UUIDv4 小写规范形且全局唯一；`anonymous=true` ⇒ name/month/avatar/amount 皆 null（金额键缺席或 null 均视为未公开）；具名行 name 非空、trim 自等、≤48 码点、NFC、禁 Cc/Cf/Cs/Zl/Zp（豁免 U+200D ZWJ）、禁 `<` `>`；month 可 null，有则为 `YYYY-MM` 或 `YYYY-MM-DD`（v691 起可到日，须真实日历），且不晚于 updatedAt＋24h 时区宽容窗（v692：UTC 基准否则东八维护者当天录不进本地当天；月形态同用窗的年月）。
- `amount`（v912，可选键）：公开打赏金额，人民币元，JSON 数值——正数、≤1000000、至多 2 位小数（CLI 入口整数值归一存 int 保证写盘字节稳定；`1e400` 解析成 inf 由有限性检查拒绝）；仅具名行可带（与 avatar 同款互斥）；只作展示，不做金额聚合与排行。旧数据无此键＝未公开金额，完全兼容。
- `avatar`（v690，可选键）：授权肖像头像，仅接受本数据分支 `assets/` 同域同径的 `.webp`（http/异域/穿越/查询串/匿名带头像一律整份拒绝）；缺失＝未授权头像（旧数据与旧版本完全兼容）。转码：`manage_supporters.py add/edit --avatar` 自动居中裁方→128×128→webp q65（Squoosh 同款 libwebp 编码器）。
- 解析层拒绝：非法 JSON/UTF-8、重复键（`object_pairs_hook` 逐层查重）、NaN/Infinity 常量、超 256KiB。未知根键/行键（含 `__proto__` 这类原型键）按键集合精确相等拒绝。
- 版本链：新 revision 必须 > 旧 revision；同 revision 内容必须语义相同（解析后逐键相等）；revision 递增时 updatedAt 不得早于旧值；每次发布是完整快照替换——删除条目即撤回，回滚=用上次合法内容（排除已撤回数据）发布更高 revision，禁止降 revision 或 force push 冒充擦除。
- 客户端缓存策略：fresh TTL 5 分钟（v702 用户指定，原 24h；未到期零网络，到期后打开名单自动重验，手动刷新仍即时 force）；最后一次成功验证后最长 7 天可离线展示并标「离线缓存 · 最近检查 …」；超 7 天不再展示人名，转入 ERROR 语义重试；304 只刷新检查时间、不改名单 updatedAt；时钟回拨/未来缓存时间 >5min 视为需重新校验。

## 3. 主进程域（domain-supporters.cjs）

- 只读 action `supporters-get`（信任门按现行域 ABI），无任何写路径。唯一数据 URL：`https://raw.githubusercontent.com/ByteRax/zcode-token-usage-statusbar/supporters-data/supporters.json`（orphan 数据分支 raw 地址；分支由维护者在合并阶段经独立授权创建，首发只允许空名单 revision 0）。HTTPS 精确 host/path、无 query/fragment、拒绝重定向；GET 仅带固定 Accept（application/json/text/plain 二选一，按 raw 媒体类型），无 Cookie/Auth/Referrer/设备 ID；尊重宿主代理与离线策略，明确离线时不发请求。
- 硬限制：单请求（含响应体）≤5s、解压后 ≤256KiB（先限长再解析）、≤1000 行；200 合法 JSON 或带有效 ETag 的 304 才接受；404（未发布）与合法空名单区分；429 尊重 Retry-After 并钳到 ≤300s；超时/TLS/5xx/坏内容一律不覆写 last-good 缓存、不自动重试，显式重试全局最小间隔 10s。
- 并发与持久化：跨窗口 single-flight（同服务最多 1 个在途请求，关闭一个窗不取消其他窗共享请求，已卸载视图丢弃迟到响应）；缓存只存验证后的 schema 投影 + etag/checkedAt/validatedAt 等元数据，读时重新校验，POSIX 0600 尽力，temp+rename 原子写，失败不破坏旧文件；失败响应正文与名单内容不进日志。域 dispose/热换跟踪在途请求与 timer，按现行 scope drain 交接，旧代不写盘、新代只接稳定缓存。
- 冷边界：`inject-main.cjs` 的 `MAIN_DOMAINS`/`DOMAIN_ACTION_PREFIXES` 登记属冷文件——首次启用需完全重启宿主，旧进程对未知 action 返回 unavailable（UI 走 UNAVAILABLE，不循环重试）；`domain-supporters.cjs` 域文件本身可按 `docs/rules/install-release.md` §8 选择性热部署，取证同现行域规则（同 PID、ACTIVE、oldResources=0、renderer gen 前进）。

## 4. 隐私与授权

- 公开名单只含明确授权记录：每次收到打赏后私下逐人确认（是否署名、展示名、是否公开月份与金额），无授权不添加；不允许依据支付账单昵称自动公开，不索要微信号或支付截图；同一人多次支持人工合并到同一已确认 id，不按昵称猜身份。账号、支付记录、次数、留言永不入库；金额自 v912 起经逐人确认后可入库展示（2026-12-29 维护者明令，此前口径为永不入库）。
- 匿名条目 name/month 全 null，仅表示「有一位不愿署名的支持者」；头像、id 均不推断任何真实身份；同名不同 id 允许共存。
- 撤回：从最新快照移除该 id（或经同意替换为匿名条目），发布更高 revision；用户刷新后整表替换、不合并旧数据。技术上限龄（24h/7d）减少长期展示，但公开 Git 历史、CDN 与第三方缓存、截图无法强制清除，紧急撤回须按维护者单独审批的历史处理政策走，不做降 revision 假擦除。
- 授权话术全文（维护者逐人发送，本节为唯一收录处）：

> 感谢你对开源项目的支持！我想在插件的公开鸣谢名单中感谢你。你可以选择不展示、匿名展示，或仅公开你指定的昵称；支持月份也可不公开。名单会由公开仓库分发，历史和离线副本可能保留。金额、微信账号及支付记录不会公开。你之后也可以联系我撤下当前名单。

（v912 起话术补句：如果你愿意，也可以选择公开打赏金额；不确认就一律不展示。）

## 5. 维护者运营

- CLI：`scripts/manage_supporters.py`（Python 标准库，仅维护者本机，不随插件分发、不联网、不 push）。子命令：

```sh
python3 -B scripts/manage_supporters.py init --out work.json          # 空种子（revision 0）
python3 -B scripts/manage_supporters.py add --file work.json --name "昵称" --month 2026-12 [--amount 20.00]
python3 -B scripts/manage_supporters.py add --file work.json --anonymous
python3 -B scripts/manage_supporters.py edit --file work.json --id <uuid> --name "新名" [--month 2026-12|--month-clear|--anonymous] [--amount 20.00|--amount-clear]
python3 -B scripts/manage_supporters.py remove --file work.json --id <uuid>   # 撤回语义
python3 -B scripts/manage_supporters.py validate work.json [--previous published.json]
python3 -B scripts/manage_supporters.py prepare --file work.json --out candidate.json
```

- 语义：具名行入库前 NFC 归一并去首尾空白再全量校验（48 码点按 Unicode 码点计，emoji 代理对算 1）；id 缺省自动 uuid4，`--id` 传入须 UUIDv4 且不重复；每次变更 revision +1、updatedAt=当前 UTC 秒，变更前打印「旧行数→新行数 + id 前 8 位」预览，结果对象先过完整校验（含链规则）才 tmp+rename 落盘；无变更不递增（no-op 报 `nothing to change`）；`validate` 失败只给原因类别不回显内容；`prepare` 产出候选快照并打印 next revision 与 updatedAt。
- 数据分支 `supporters-data`：orphan 分支，只承载 `supporters.json` 与分支说明（README/校验工作流可选）；创建与首发（仅空名单 revision 0）须维护者独立明确授权，禁 force push、禁降保护；不修改主分支 CI，主插件构建/发版与名单数据更新互不触发。
- 发布步骤：①逐人授权（§4）→ ②CLI 编辑并 `validate --previous` 已发布快照 → ③`prepare` 出候选、人工复核字段/重复 id/revision/updatedAt → ④在数据分支提交候选（人工确认，CLI 不 push）→ ⑤发布后 GET raw URL 核对内容/ETag/HTTP 并 UI 手动刷新。CDN 缓存可能延迟，不承诺所有用户即时可见；客户端 24h 到期后重验。
- 演示数据隔离：`supporters.demo.json` 与 `tests/fixtures/supporters/valid-nine.json` 字节相同（向量刻意复用同一组合成假名），仅允许存在于测试夹具；源码与分发面（overlay.js、src/、域 cjs、plugins/、docs/）禁止出现演示人名/ID，也不得把演示名单发布到任何数据分支。

## 6. 与工作包（RaxBox-Supporters-Goal）的差异记录

| # | 差异 | 理由 |
|---|---|---|
| 1 | 弹窗标题行不做 icon + 文本复刻，生产为纯文本标题 | 生产壳 `openMpShell` 标题本就是纯文本（与 v652 contact 弹窗一致），加图标需改通用壳或引入新图标通道，收益为零还扩大回归面；工作包原型的 icon 属设计稿装饰。 |
| 2 | 头像色板用固定低饱和双主题对，不逐宿主 token 生成 | 宿主语义 token 无「按 id 稳定映射的成对色」现成体系（usage-chart 六色是图表专用），自算色相易撞 AA 对比度；固定低饱和双主题色对（深/浅各一组）保证任意 id 映射可读且深浅色可翻转。 |
| 3 | 响应式用视口媒体查询，不用 JS 测量 | 与 `.zu-cs` 段（contact 弹窗 ≤460px 单列）同一惯例；JS 逐帧测量引入监听与清理负担，媒体查询零脚本且 reduce-motion/缩放语义一致。 |
| 4 | 不复用工作包 `fetchBytes`（无 ETag/304、超时 30s/60s、Accept 固定 octet-stream） | 缓存契约要求 ETag/304 只刷新检查时间、5s 超时、JSON/raw 媒体类型白名单，工作包工具的常量全部不满足；域内自带严格 GET（精确 URL/拒重定向/限长限流），避免为兼容旧参数面增加分支。 |
| 5 | 英文日期用 ISO YYYY-MM-DD，不用原型的本地化英文日期 | 月份数据本就是 YYYY-MM，ISO 展示免 `toLocaleDateString` 依赖与时区偏移歧义，双语版式等宽稳定；原型英文日期仅为视觉示意。 |

## 7. 测试映射（qa/TEST-MATRIX → 本仓）

| 矩阵 | 本仓落地 |
|---|---|
| DAT01/DAT02（schema 边界、revision 链） | `tests/test_supporters_data.py`：50 份 `tests/fixtures/supporters/` 向量（valid 13 全过 / invalid 32 全拒 / pair 5 链对拍：回滚、同 revision 不同内容、updatedAt 回退拒，同 revision 同内容与更高 revision 接受）；Python 与 `tests/domain-supporters.test.cjs` 共用同一夹具目录全量对拍 |
| DAT03（空种子/demo 隔离） | `tests/test_supporters_data.py`（SupportersDemoIsolationTests：demo 文档可作校验输入；运行时分发面零演示人名/ID；仓库无 demo 文件名）+ `init` 空种子断言 |
| OPS01（名单维护 CLI） | `tests/test_supporters_data.py`：init→add→edit→remove→prepare 一条龙、revision 单调、匿名互斥、原子写（rename 抛错旧文件不动、无 tmp 残留）、同名不同 id、NFC/码点/ZWJ 边界、固定时钟（`now` 注入） |
| UI01–UI11 / PERF / A11Y（底栏入口、九态、单层互切、几何、主题、焦点） | `tests/overlay-supporters.test.cjs` + `tests/overlay-settings.test.cjs`（overlay 侧并行角色落地，名称按仓库 `overlay-*` 惯例） |
| UI03 返回链 + REG01（二维码零回归） | `tests/overlay-contact-support.test.cjs`、`tests/test_contact_qr_assets.py`（资产 hash 不变；v685 导航节见 specs/contact-support.md） |
| NET01–NET05 / CACHE01–03 / IPC01–02 / HOT01–03（域请求白名单、TTL、single-flight、原子缓存、信任门、热更） | `tests/domain-supporters.test.cjs`（域侧并行角色落地，冷边界「待完全重启」按域规则报告） |
| REG02（分发/构建登记） | `tests/test_plugin_package.py` + check_deps/impact/conventions 按现行规则 |
| GATE01 | `python3 -B scripts/check_all.py --dev` 定向收口（本数据层文件不改变运行链；提交/合并前不跑全量门禁，2026-12-11 明令，发版才跑 `--full --fresh`） |
