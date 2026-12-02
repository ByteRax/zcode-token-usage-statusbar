# 画廊页面抓取摘要（HTML 不整页入库）

抓取时间 2026-12-02（UTC），awesome-codex-pet 钉 `f391d5a4b9f2217bdeaeee1b6e7b42b1e6c55007`。完整 HTML 原文在运行证据目录 E/agents/A-fixtures/（不入库）。本文件是测试断言的证据锚点：tests/pet-gallery-contract.test.cjs 断言其中的状态码记录。

## codexpet.top

- `https://codexpet.top/zh/install` — **200**（53,188B，sha256 `ed26de31…c7`）。页面 `<pre>` 内唯一命令模板：`npx --yes @legeling/codex-pet install <pet-slug--author-slug>`。FAQ 文本：「重新安装已有 id 时必须显式添加 --force」（--force 是 CLI 开关，不由 install-command.mjs 生成）。无 `/en/install`（见下）。
- `https://codexpet.top/en/install` — **404**。站点无英文安装路径。
- `https://codexpet.top/zh` — **200**（59,391B，sha256 `5bdd52f4…6e`）。首页无 `/pets/` 链接。
- 宠物详情页 URL 形态：**`https://codexpet.top/pets/<pet-slug--author-slug>` → 200**（`/pets/firefly--lingxiaotian` 200，66,062B，sha256 `9e87eb9e…84`；`/pets/agamemnon--kazecreator` 200，69,728B，sha256 `ae86e13a…1b`）。**`https://codexpet.top/zh/pets/<id>` → 404**、`/zh/pet/<id>` → 404（详情页无语言前缀）。详情页逐只展示作者（如 "by legeling" / "by kazecreator"）与站点级声明「Code under MIT · Pet assets under CC BY-NC 4.0」。
- 站点页脚许可（两页实证）：代码 MIT，宠物素材 CC BY-NC 4.0。

## petdex.dev

- `https://petdex.dev/zh/docs` — **200**（197,880B，sha256 `d01f680c…c1`）。安装等价写法：`npx petdex install <宠物名>` 与 `curl -sSf https://petdex.dev/install/<宠物名> | sh`；另有 `npx petdex login` 与本地集成钩子 `curl -X POST http://127.0.0.1:7777/state`（与宠物安装无关，解析器不得把 127.0.0.1 或 crafter-station/petdex 当资源来源）。
- `https://petdex.dev/pets/boba` — **200**（185,074B，sha256 `77c6060b…83`）。页面 CSS 内联每行帧数与时长：row0-8 = 6,8,8,4,5,8,6,6,6 帧（700–1100ms），图集宽 1536px——与合同标准帧表一致。
- 安装脚本 `/install/<slug>`（直出 sh 文本，705–799B，只存文本不执行）：
  - `https://petdex.dev/install/boba` — **200**，curated 路由：`https://assets.petdex.dev/curated/boba/petjson-v2.json` + `.../sprite-v2.webp`（kebo 同形态）。
  - `https://petdex.dev/install/aurelion-sol` — **200**，community 路由：`https://assets.petdex.dev/pets/aurelion-sol-6548208c21c5/petjson.json` + `.../sprite.webp`（bee-teemo-29e1a760e082、cat-in-the-box-shaco-de6735e413ed 同形态）。
  - 脚本恒发 `-e "$PETDEX_REFERER"`（`Referer: https://petdex.dev/`）；实测**不带 Referer 也 200**（非硬门槛）。落盘名（pet.json / spritesheet.webp）与远端名（petjson*.json / sprite*.webp）不同名——配对按目录前缀，不按文件名。
- 无登录、无查询串、无其它域名参与安装；petdex 未逐只标注素材许可（按「许可证未知」处理）。

## raw.githubusercontent.com（钉 commit 抓取）

- `.agents/skills/hatch-pet-v2/references/codex-pet-contract.md` — **200**，blob `3215bd5d…`（与开发包引用一致）。
- `scripts/install-command.mjs` — **200**，blob `f98bce4c…`（与开发包引用一致）。
- `scripts/install-pet-remote.mjs` — **200**，blob `aea7f6c4…`（开发包未钉 blob；其 manifest hash 校验范围 L207-310 成立）。
- `install-manifest.json` — **200**，173,683B，blob `092f1f4a…`；388 条（142 V1 + 246 V2）。
- `pets/firefly--lingxiaotian/pet.json` — **200**（240B），sha256 与 manifest `petJsonSha256` 逐字吻合；`spritesheet.webp` HEAD 200（图集二进制不入库）；`spritesheet.png` 404（画廊只发 WebP）。
- `pets/agamemnon--kazecreator/pet.json` — **200**（337B，V2 带 `spriteVersionNumber:2`）；`spritesheet.webp` HEAD 200。

## openai/skills（官方基线）

- `skills/.curated/hatch-pet/references/codex-pet-contract.md` @ `49f948faa9258a0c61caceaf225e179651397431` — **200**，788B，blob `6dc57cc1…`：1536×1872、8 列 × 9 行、格 192×208 透明、未用格全透明、manifest 无版本字段（缺省 V1）。与 awesome V2 合同（1536×2288、11 行、`spriteVersionNumber:2` 必带、16 向环视）构成 V1/V2 双契约。
