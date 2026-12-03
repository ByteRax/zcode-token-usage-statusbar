# specs/smart-pet-animations.md — Pet 3.0 受信动画扩展、能力表与原生睡姿（H 角色）

冻结接口：`interfaces.md` §0 总则、§5 门面 `zuPetAnim`、§10 动画、§12 归属。本规格是实现依据；
与源码/测试冲突时以源码与测试为准并回改本文。基线 fork/main 993ca545（overlay v573）。

## 1. 目标与边界

- 建立受信内置动画扩展机制：schema、主进程严格校验、`pet-lib-anim-list` 列表动作、渲染端能力表与 fallback。
- 原生六宠（glm/clawd/cat/dragon/whale + 三只 mini，roster 键 g/c/k/d/w/m）各新增两套程序绘制睡姿：
  蹲睡 `sleepCrouch`、趴睡 `sleepProne`，各含 start/loop/end 三段。原创原生绘制，允许入库。
- 标准图集合同**不改**（V1 1536×1872 / V2 1536×2288、192×208、8 列、57+16 帧；`src/pet/00-parse.cjs`/`01-zip.cjs`/`02-image.cjs` 不动）。
- **授权结论（如实）**：内置包「智谱娘 · 小谱」按 `THIRD_PARTY_NOTICES.md` 记录由维护者决定以现状分发，
  但该素材**无许可证文件**、角色归属与**衍生授权未获权利方书面确认**——制作并分发智谱娘的衍生新帧
  没有可核实的公开授权证据 → **本期不打包任何衍生帧**；扩展机制、fallback、原生绘制道具与预览照做。
  工作包 06-ACCEPTANCE G10 的「智谱娘动作专属素材」子项 = **BLOCKED**（原因：授权与实际素材缺失），
  不伪称完成。
- 不开放第三方扩展 ZIP；不新增根运行模块、不新增分发清单条目（零登记）。

## 2. 主进程受信扩展（`src/pet/14-anim-ext.cjs`）

拼接进 `pet-library.cjs`（单 CommonJS 作用域，字典序 14 在 00–07 之后）。只声明 `const`/`function`；
`module.exports` 仍只在 `06-service.cjs` 末尾。G 的扩展分发器（interfaces §11.2）在 `PET_LIB_REQ_KEYS`
查表前先查本分片白名单。

### 2.1 声明面（G/主 Agent 集成挂钩）

| 名字 | 形态 | 用途 |
|---|---|---|
| `PET_ANIM_REQ_KEYS` | `{"pet-lib-anim-list": ["action","requestId"]}` | 分发键白名单（多余键 = invalid） |
| `PET_ANIM_ACTIONS` | `["pet-lib-anim-list"]` | 动作名数组（分发器枚举用） |
| `petAnimExtHandle(req, ctx)` | 函数 | 处理 `pet-lib-anim-list`，成功回执 `{ok:true, protocol:1, extensions, caps}` |
| `petAnimList()` | 函数 | 只读内置受信 sidecar 常量表，返回 `{ok:true, extensions, caps}`；失败不抛 |
| `petAnimExtValidate(obj, manifest)` | 函数 | 纯校验器（供测试与 load 复用） |
| `petAnimExtLoad(rawText, manifest)` | 函数 | 严格 JSON 解析（复用 `parsePetJson` 的重复键/原型键/NaN 拒绝）+ sha256 钉死 + 校验 |
| `petAnimExtDisposeAll()` | 函数 | 生命周期收口占位（本期零定时器/零监听，恒等空操作，供 `disposeAll()` 追加） |

### 2.2 sidecar `pet-animations.json` schemaVersion 1

只接受**项目自带、哈希钉死**的内置 sidecar（内嵌常量表 `PET_ANIM_BUILTIN_SIDECARS`，本期为空数组）。
每条目字段（未知顶层键拒绝；深度内拒绝 `__proto__`/`constructor`/`prototype`；数字必须有限整数）：

```
schemaVersion: 1                    // 严格 === 1
petKey: string                      // 冻结正则 /^(native:[a-z][0-2]?|(acp|petdex|cxp|local)-[a-z0-9][a-z0-9._-]{0,95})$/
requirePackage: { sha256: 64hex }   // 与已安装包整包指纹绑定；同键换包后不套用旧扩展
atlas: {                            // 扩展图集描述符（独立于标准 V1/V2 尺寸，但格几何必须自洽）
  path: string,                     // 纯文件名 ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(png|webp)$；无目录/无 ..；
                                    // 拒 .js/.svg/.html/任何 URL 形态（不加载 JS/SVG 外链/视频链接）
  sha256: 64hex, width, height, cellWidth, cellHeight, cols, rows   // 正整数，cols*cellWidth===width，rows*cellHeight===height
}
actions: { [actionId]: { frames: [[row, col, ms], ...] } }   // actionId ^[a-z][a-z0-9-]{0,31}$
animations: {
  sleep: [ { id, start: [actionId], loop: [actionId], end: [actionId] } ],   // 1..4 套；loop 非空；start/end 可空数组
  balance: [actionId × 6],          // 恰 6 个：档0..5（钱袋满溢/金袋叮当/钱袋如常/数金皱眉/袋空如洗/分文不剩）
  events: { thinking, typing, building, compacting, subagent, result,
            waiting, success, error },                                        // 恰这 9 个固定工作相位，每个→actionId
  click?: [actionId], impact?: [actionId], whisper?: [actionId], weather?: [actionId]   // 可选池 1..8
}
```

约束（违反即整条拒绝，fail-closed，绝不部分采用）：

- `cell` 引用只允许已登记图集格：`0 <= row < rows && 0 <= col < cols`。
- 时长 `ms` 整数 40–2000；每动作 ≤32 帧；全部动作帧总数 ≤512；动作数 ≤64。
- 解码预算：`width*height*4 <= 32MiB`（RGBA 解码字节）。
- 拒绝：重复 actionId（严格 JSON 解析层拒绝重复键）、未知 actionId 引用、越界格、空白时长、
  恶意路径、JS/SVG/外链/视频链接、原型污染键、schemaVersion 非 1。
- 绑定：`ext.petKey === manifest.petKey` 且 `ext.requirePackage.sha256 === manifest.packageSha256`；
  不匹配（含同键换包）→ 拒绝 `package_mismatch`。
- `manifest = { petKey, packageSha256, sidecarSha256? }`；`petAnimExtLoad` 计算 rawText 的 sha256，
  提供 `sidecarSha256` 时必须一致（钉死）。

错误码（本分片自有一套，前缀 `anim_`）：`anim_bad_json` `anim_schema_version` `anim_proto_key`
`anim_bad_pet_key` `anim_package_mismatch` `anim_sidecar_hash` `anim_unknown_key` `anim_bad_atlas`
`anim_bad_asset_path` `anim_bad_actions` `anim_unknown_action` `anim_cell_out_of_range`
`anim_frame_ms` `anim_too_many_frames` `anim_budget_exceeded` `anim_bad_sleep` `anim_bad_balance`
`anim_bad_events` `anim_bad_pool`。

### 2.3 列表与 caps

- `petAnimList()` 校验常量表全部条目，非法条目跳过（不外泄错误细节给渲染端，只记 `skipped` 计数）。
- 成功：`{ok:true, protocol:1, extensions:[{petKey, schemaVersion, actions:[actionId…], sleepSets:[set id…]}], caps}`。
- 本期没有任何可分发扩展素材：`extensions: []`、`caps = {supported:false, reason:"no-licensed-assets"}`；
  机制照常可测（校验器/加载器/分发器单测覆盖）。`pet-lib-anim-list` 无失败分支（除传输层）。
- 扩展与标准行互斥：扩展只声明**非标准**动作（idle/running/waving/jumping/failed/waiting/review 九标准行
  不允许出现在 `actions`——由校验器拒绝 `anim_bad_actions`），避免与 `ZU_PET_ROWS` 语义冲突。

## 3. 渲染端门面（`src/overlay/05-pet-anim-core.js`）

顶层零副作用纯数据 + 纯函数；命名前缀 `zuPetAnim*`；模块级单例 `zuPetAnim`（interfaces §5）。
跨分片（B 预览 Tab、C2 行为运行时）只在调用时解析。

### 3.1 动作 ID 全集与分类

`zuPetAnim.ids`：字符串数组（全集，去重）。`zuPetAnim.categories`：`{daily, work, balance, interact,
sleep, exclusive}` → id 数组（并集 = ids，两表互相可校验）。分类沿用规格「日常/工作/余额/互动/睡眠/专属」。

- **现有全部 `data-pose` 值（06 分片预览格 30 个）必须都在 ids 内**，保证预览每项可达：
  idle, idle-look, idle-wave, idle-laptop, walk, thinking, typing, building, compacting, music,
  conducting, happy, glmCode, chroma, dragonFlame, chaseDot, angry, slashPlan, slashLearnBulb,
  slashTeam, peek, notification, error, sleeping, waking, poke-left, poke-right, tickle, drag, squash。
- 工作相位/标准行动作补齐：subagent, result, waiting, success, review, failed, running, interrupted, write。
- 余额六档：balance-full（档0 满溢）、balance-glow（档1 叮当）、balance-ok（档2 如常）、
  balance-worry（档3 皱眉）、balance-low（档4 袋空）、balance-empty（档5 分文不剩）。
- 一次性动作：click, impact, whisper, dream, weather。
- 新睡姿：sleepCrouchStart, sleepCrouch, sleepCrouchEnd, sleepProneStart, sleepProne, sleepProneEnd。

### 3.2 能力表 `capsFor(petKey, info)` → `{kind, support}`

- `petKey` 匹配冻结正则；`native:` 前缀 → kind `native`（键段 g/c/k/d/w/m0/m1/m2 → 画种 glm/clawd/cat/
  dragon/whale/mini×3）；库键 → kind `sprite`，`info.version`（1|2，缺省 2）只影响环视等消费侧，
  不改能力级别；`info.builtin`（内置智谱娘包，V2 图集）同 sprite。
- `support`: 每个 animId → `native|sprite|prop|static|none`：
  - native 宠：原生姿态全集 = `native`；whisper/dream = `prop`（原生思考泡/睡眠 Zzz 道具）；其余 = `static`。
  - sprite 宠：九标准行（idle/running/waving/jumping/failed/waiting/review/running-left/running-right）= `sprite`；
    睡眠类 = `prop`（静态 idle + 原生绘制 Zzz）；其余 = `static`（静态 idle 兜底）；未知 id = `none`。
  - 传入 `info.extensions`（来自 `pet-lib-anim-list` 且哈希校验通过）时，对应 petKey 的扩展动作/睡姿集
    升级为 `sprite`（渲染端后续经适配器播放扩展图集；本期列表恒空，机制先可测）。
- 未知/非法 petKey → `{kind:"none", support:{}}`（fail-closed）。

### 3.3 解析 `resolve(petKind, petKey, animId, caps)` → `{type, pose?|row?|prop?, ext?, degraded, note?}`

- `petKind ∈ {native, sprite-v1, sprite-v2, builtin}`（builtin ≡ sprite-v2）。
- **扩展优先**：caps 携带该 petKey 的受信扩展且包含 animId → `{type:"sprite", row:animId, ext:true, degraded:false}`。
- 原生宠：animId 是原生姿态 → `{type:"native", pose}`；whisper/dream → `{type:"prop", pose:"idle", prop:"thought"|"zzz"}`；
  balance 六档 → 档0 `idle-wave`、档1 `leap`、档2/3 `idle`、档4 `idle`、档5 `error`（原生不是降级，degraded:false）；
  工作相位原生映射：thinking→`thinking`、typing→`typing`、building→`building`、compacting→`compacting`、
  subagent→`building`、result→`idle`、waiting→`idle`、success→`happy`、error→`error`、interrupted→`idle`。
- sprite 宠 fallback（degraded:true + note「非专属素材」）：
  - 思考/生成/工具/子代理/压缩/result → `running`；waiting → `waiting`；success → `review`（一次性语义由
    调用方 animator 保证）；error → `failed`；interrupted → `idle`；happy/tickle/drag 等互动 → `idle` 静态。
  - 余额高档（balance-full/glow）→ `waving`；正常（balance-ok/worry）→ `idle`；低档（balance-low）→ `waiting`；
    空档（balance-empty）→ `failed`（一次性）。
  - click/impact/whisper/dream/weather → `{type:"prop", pose:"idle", prop:"zzz"|"thought"|null}` 静态兜底。
  - 睡眠类（sleeping/sleepCrouch*/sleepProne*）→ `{type:"prop", pose:"idle", prop:"zzz"}`：静态 idle + 原生绘制 Zzz。
- note 形态：`{zh:"…", en:"…"}` 双语对象，内容说明「使用标准动作回退，非专属素材」；native/扩展路径无 note。
- 未知 animId / 未知 petKind → `{type:"static", pose:"idle", degraded:true, note}`（绝不推断离线或失败）。

### 3.4 睡姿 `sleepPose(setId, phase)` → 原生姿态名

- setId `default|crouch|prone`（非法值 → default）；phase `start|loop|end`（非法值 → loop）。
- 返回：default → `sleeping`/`sleeping`/`waking`；crouch → `sleepCrouchStart`/`sleepCrouch`/`sleepCrouchEnd`；
  prone → `sleepProneStart`/`sleepProne`/`sleepProneEnd`。
- sprite 宠无扩展不用本函数的 crouch/prone 段（`resolve` 已兜底静态 idle + Zzz）；
  行为端（C2）按 `pets.<petKey>.sleepSetId` 与 `sleep.poseSet` 选择 setId。

## 4. 原生睡姿绘制（`src/overlay/05-pixel-mascot.js` 绘制区 77–520）

只改 `ZU_MASCOT_PROP_PAL`/`ZU_MASCOT_ATLAS`/`zuMascotBuildLayers`/mini 帧派生段（77–520）；
**不改** `zuMascotRenderActor` 姿态级联、`ApplyPhase`、`Tick`、`BindInput`、`onContextMenu`
（C2 第二轮接线时经 `zuPetAnim.sleepPose` 传入新姿态名）。

- 新姿态名：`sleepCrouchStart` `sleepCrouch` `sleepCrouchEnd` `sleepProneStart` `sleepProne` `sleepProneEnd`。
- 三段语义：start 入睡（眼半闭、身体下沉、无 Zzz）；loop 熟睡（闭眼、呼吸下沉、Zzz 交替——沿用
  `Math.floor(tickIdx/5)%2` 的 z1/z2 节拍）；end 醒转（眼半开/前爪上举伸展、无 Zzz）。
- 蹲睡（crouch，蹲坐闭眼）：大宠 body=stand + legs=crouch + 眼 shut/loafShut + 尾 curl、sink 1；
  趴睡（prone，压平伏地）：大宠 body=loaf/squash + 耳 airplane（压伏）+ 眼 loafShut/blink + 前爪收拢
  （dragon/whale paws=tuck）、sink 1。与现有 `sleeping`（feline loaf / clawd squash，无 sink）保持可区分。
- mini 三蟹：crouch = 整帧闭眼重着色 + 下沉 1px + Zzz；prone = 新增手工压平帧（保留身份元素：
  牛仔帽檐 H、墨镜 Gg、巫师帽 MM，去帽顶、收腿、闭眼），Zzz 同款。
- 全部新姿态必须逐画种可绘制（`zuMascotDraw` 产非零像素）且画在 72×56 / mini 40×36 画布内
  （Zzz 在 loop 段与 sleeping 同款节拍，边界行为一致）。

## 5. 图集 QA（`scripts/pet_atlas_qa.py --ext <pet-animations.json>`）

新增扩展包只读 QA 模式（Pillow 真实解码，开发/验收环境）：

- 读取 sidecar JSON + 其 atlas 文件；校验 sidecar 自身 sha256（`--ext-sha` 可选钉死）、尺寸与描述符一致。
- 逐动作逐帧（真实解码 RGBA）：空白帧（无不透明像素）= error；相邻帧逐字节相同 = error
  （「不重复到无法区分」；想保持用更长 ms，不靠重复帧）；包围盒触格边 = error（裁切风险，对齐
  标准 QA 的 clipped_cells 判定）。
- 身份一致：逐帧主色（不透明像素中占比最高的 RGB）逐动作投票，偏离动作众数色的帧 = error
  `identity_drift`；动作级主色占比 < 0.34 = warning `weak_identity`（阈值在 QA 报告中如实给出）。
- 预算复核：帧数/时长上限与 §2.2 一致（Python 侧独立复核，防 Node 校验器单点）。
- 退出码与 JSON 报告结构沿用既有 QA（errors 数组非空 = exit 1；stdout 恒纯 JSON）。

## 6. 测试与验收

- `tests/overlay-pet-anim-core.test.cjs`：ids ⊇ 全部 data-pose（从 06 分片源码提取对照）；categories 并集
  一致；每类宠物（native 六画种 / sprite V1/V2/builtin）fallback 映射全表；degraded 与 note；
  sleepPose 三套×三段；非法参数回退；V1 宠能力表与 V2 同（环视归消费侧）。
- `tests/pet-anim-ext.test.cjs`（`loadPetLibrary({slices:["14-anim-ext.cjs"]})`）：合法夹具通过；
  重复键 / 未知 actionId / 越界格 / 时长越界 / >32 帧 / 预算超限 / 恶意路径 / .js·svg·URL /
  原型键 / schemaVersion≠1 / sidecar 哈希不符 / 同键换包 → 全部拒绝；`petAnimList()` 空列表 +
  `caps.supported:false, reason:"no-licensed-assets"`；`petAnimExtHandle` 回执形状与协议字段。
- `tests/test_pet_atlas_qa.py` 追加 `--ext` 用例（真实解码 Pillow，仅 CI/开发环境）：合法扩展夹具无 error；
  空白帧 / 相邻重复 / 裁切 / 身份漂移 / 尺寸不符 → 对应 error。
- 既有 `tests/overlay-pixel-mascot.test.cjs`（姿态预览含 sleeping/waking）与 `tests/overlay-pet-sprite.test.cjs`
  必须仍过：本规格不改变任何既有姿态的层选择，仅新增分支与新增 mini 帧，预期零修改。
- 新增测试文件过 `python3 -B -m unittest tests/test_test_file_layout.py`（守卫恰一且在末尾）。

## 7. 交付与集成说明（roles/H-integration.md 承载）

- G 分发器：`handle()` 查 `PET_LIB_REQ_KEYS` 前先查 `PET_ANIM_REQ_KEYS` 并转 `petAnimExtHandle`；
  `disposeAll()` 追加 `petAnimExtDisposeAll()`；`createPetLibraryDefault()` 装配扩展上下文（本期传空）。
- B 预览 Tab：`zuPetAnim.ids/categories/capsFor/resolve` 消费示例；余额 fixture slider → `resolve` 的档位 id；
  V1/V2 缺扩展动作时按 note 标注降级，不把静帧假称完整动画。
- C2 接线：睡眠三段经 `zuPetAnim.sleepPose(setId, phase)` 取姿态名后传 `zuMascotDraw`；
  一次性动画经 `zuPetAnim.pickAnim`（C 职责）→ `resolve`。
- 渲染端新增分片 `05-pet-anim-core.js` 与主进程 `14-anim-ext.cjs` 由既有构建脚本按字典序自动拼接，
  零清单登记；`sync_plugin.py` 重建两产物并同步副本。
