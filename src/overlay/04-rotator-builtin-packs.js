  /* ==================== 状态轮播：内置词包纯数据（默认包 ×1） ====================
   * 词包已外移（perf-lag-reduction.md（git 历史） 规则 30）：随插件分发的内置词包只保留 1 个默认
   * 双语包 coding——中英各 13 条，覆盖 running / thinking / long 三相；短语逐条取自原 16 包
   * （大部分来自原 coding 包），其中 running / thinking 相各语言的 {tps} 条目借自原摸鱼包，
   * 以保住 v443 的全库性质：默认词池每一相、每一语言都至少有一条带 {tps} 的短语。
   * 原 16 包中的其余 15 包（毛选语录、反代、DeepSeek、西方/中国 AI 圈、系统管理、数学物理、
   * 摸鱼、网络梗、日常、社区投稿、广告、求 star、星标路由、编程珠玑）已原样归档到仓库文档
   * docs/rotator-packs/extra-packs.json：纯文档资料，不进 sync_plugin.py 清单、不进插件 ZIP、
   * 不进运行目录，运行时也不读取（旧偏好里引用这些包 id 的 enabledPacks 一律丢弃）。
   * 拼接契约：build_overlay.py 按文件名字典序拼接，本文件（04-rotator-*）排在
   * 04-status-rotator-data.js 之前——ZU_ROTATOR_BUILTIN_PACKS 先于该分片内
   * ZU_ROTATOR_PACK_BY_ID 索引构建与全部消费端（05 运行时 / ⚙ 面板）定义。
   * 维护提示：
   * - 每包结构 { id, label:{zh,en}, phrases:{zh|en:{running|thinking|long:[...]}} }；
   *   phase 键可缺（消费端逐键判空），短语为字符串或 { text, weight } 对象，可用 17 个
   *   实时占位符（{elapsed} {tps} {model} 等）。
   * - 消费一律经 ZU_ROTATOR_PACK_BY_ID；新增/删除词包必须同步 04-status-rotator-data.js 的
   *   ZU_ROTATOR_PACK_META（⚙ 面板勾选清单与 enabledPacks 默认集的来源），否则新包不进面板、
   *   enabledPacks 清洗会剔除未知 id。
   * - 改本文件后无需动消费端；数据经 vm/测试回归（tests/overlay-status-rotator.test.cjs）。
   * ========================================================================== */
  var ZU_ROTATOR_BUILTIN_PACKS = [
  /* ---- 程序员搬砖（coding）：唯一默认双语包 ---- */
  {
    id: "coding",
    label: { zh: "写代码日常", en: "Coding" },
    phrases: {
      zh: {
        thinking: [
          "正在输出 Let me…",
          "正在把模型名字换来换去…",
          "正在将 token 变成向量…",
          "正在引用空指针…",
          {"text":"正在用 {tps} tok/s 的速度认真摸鱼…","weight":2}
        ],
        running: [
          "正在用vibe coding糊弄需求…",
          "正在修复修 bug 的 bug…",
          "正在递归安装 node_modules…",
          "正在把 10 行代码扩写成 1000 行…",
          {"text":"正在以 {tps} tok/s 巡航摸鱼…","weight":3}
        ],
        long: [
          "正在思考电车难题…",
          "正在优雅地睡过整个 CI…",
          {"text":"正在以 {tps} tok/s 搬砖，工期另算…","weight":3}
        ]
      },
      en: {
        thinking: [
          "Frankensteining open-source models…",
          "Hallucinating with confidence…",
          "Outputting 'Let me'…",
          {"text":"Calling a function that doesn't exist…","weight":3},
          {"text":"Slacking off in earnest at {tps} tok/s…","weight":2}
        ],
        running: [
          "Vibe-coding your requirements…",
          "Fixing the bug that fixed the bug…",
          "Recursively installing node_modules…",
          "Formatting code even the gods can't read…",
          {"text":"Cruising at {tps} tok/s on company time…","weight":3}
        ],
        long: [
          "Being overwhelmed by the tool overload…",
          "Sleeping through the whole CI with grace…",
          {"text":"Hauling bricks at {tps} tok/s…","weight":3}
        ]
      }
    }
  }
  ];
