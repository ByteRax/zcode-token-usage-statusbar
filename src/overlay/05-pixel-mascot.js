  /* ---------- 像素伙伴 ----------
   * 统一 Canvas 像素栅格渲染（对齐 obsidian-prism 像素风 + 参考 0DNANCY/agy-claude-style 互动与礼貌避让）：
   * 支持自由单宠配置（Claude 蟹 / Gemini 猫 / GPT 白龙 / DeepSeek 蓝鲸 / 迷你小蟹角）与 4 快捷预设，
   * 支持叠叠乐（v670 起上限 100 层、自由停放同权参与：找塔/当塔/随塔/下落上塔，含抽底补位与塔顶摇晃）、
   * 抛掷物理惯性、迷你蟹翻越、白龙喷火/激光点剧场、斜杠命令反应、
   * Gemini 猫彩虹极光、11 款昼夜像素摆件（含呼吸微光光晕）与减弱动态效果适配。
   * PC4 Beta：睡眠权威移交 ZU_PC4_RUNTIME（ZU_MASCOT_PC4_API.setSleepPhase
   * 投影，X06 删除 60s 自动打盹）；手动睡眠意图经 requestSleepIntent 上报（拖拽=显式唤醒并标注）；总拍经
   * setPump 注入 V2 runtime 泵；昼夜摆件/环境层由 env-scene 统一渲染（X09，pc4CreateEnvFx
   * {mount,update,dispose}，本地自绘摆件与交互件已随 V1 链删除）；气泡锚点/演员清单/一次性动画经
   * getStageAnchor/listActors/playAnim 供 05-pet-companion-stage 表现层消费；菜单与额度的中性事实
   * 短句走本分片的 zuMascotPc4FactSay 最小事实气泡（V1 门面 zuPetBhv 已删，X14）。
   * 顶层零副作用：只声明变量与函数，由 12 分片 spawnInstance 末尾幂等调用 zuMascotBoot() 启动。 */
  var ZU_MASCOT_STYLE_CLS = "zu-mascot-style";
  var ZU_MASCOT_STAGE_CLS = "zu-mascot-stage";
  var ZU_MASCOT_STAGE_INSET = 14, ZU_MASCOT_STAGE_H = 56;   // 停靠态舞台相对宿主（输入面）的内缩与高度（CSS 同源常量；必须先于 ZU_MASCOT_STYLE 赋值——样式串在模块顶层即拼装，var 提升不提升值）
  var ZU_MASCOT_STAGE_LIFT_Z = 31;                          // 高于主题图层 .zu-theme-layer（z-index:30），远低于弹层/提示（2147483000+）；停靠态升层舞台与自由停放舞台共用
  var ZU_MASCOT_PX = 3;
  var ZU_MASCOT_MINI_PX = 2;
  var ZU_MASCOT_MAX_TOWER = 100;
  var ZU_MASCOT_TOWER_GUARD = 128;   // 叠塔链遍历防御帽（脏数据成环时截断；≥ MAX_TOWER，与 16 名册帽间留余量）
  var ZU_MASCOT_TICK_MS = 100;
  var ZU_MASCOT_GEO_RECHECK_MS = 1000;   // 舞台几何缓存兜底对账间隔（v587 调度预算）
  var ZU_MASCOT_PHYS_MIN_STEP_MS = 33;   // 物理步进预算：运动中至多 30 步/秒（拖拽中豁免保持每帧）
  var ZU_MASCOT_SPECIES = ["glm", "clawd", "cat", "dragon", "whale", "minicrab"];
  var ZU_MASCOT_MODES = {
    duo: ["clawd", "cat"],
    quad: ["clawd", "cat", "dragon", "whale"],
    quad_crabs: ["clawd", "cat", "dragon", "whale", "cowboy", "shades", "wizard"],
    five_crabs: ["glm", "clawd", "cat", "dragon", "whale", "cowboy", "shades", "wizard"],
    off: []
  };
  var ZU_MASCOT_NAMES_ZH = {
    clawd: "Claude 蟹",
    cat: "Gemini 猫",
    dragon: "GPT 白龙",
    whale: "DeepSeek 蓝鲸",
    glm: "GLM 小智",
    minicrab: "迷你小蟹角",
    cowboy: "迷你小蟹角（牛仔）",
    shades: "迷你小蟹角（墨镜）",
    wizard: "迷你小蟹角（巫师）"
  };
  var ZU_MASCOT_NAMES_EN = {
    clawd: "Claude Crab",
    cat: "Gemini Cat",
    dragon: "GPT White Dragon",
    whale: "DeepSeek Blue Whale",
    glm: "GLM Xiaozhi",
    minicrab: "Mini Crab",
    cowboy: "Mini Crab (Cowboy)",
    shades: "Mini Crab (Shades)",
    wizard: "Mini Crab (Wizard)"
  };

  var ZU_MASCOT_STYLE =
    "." + ZU_MASCOT_STAGE_CLS + "{position:absolute;left:" + ZU_MASCOT_STAGE_INSET + "px;right:" + ZU_MASCOT_STAGE_INSET + "px;bottom:100%;height:" + ZU_MASCOT_STAGE_H + "px;" +
    "pointer-events:none;overflow:visible;z-index:25;transform:translateZ(0);will-change:transform;-webkit-app-region:no-drag;user-select:none;transition:opacity 120ms ease}" +
    "." + ZU_MASCOT_STAGE_CLS + "[data-polite=\"hide\"]{opacity:0;pointer-events:none}" +
    "." + ZU_MASCOT_STAGE_CLS + "[data-polite=\"hide\"] .zu-mascot-actor,." + ZU_MASCOT_STAGE_CLS + "[data-polite=\"hide\"] .zu-mascot-hab-wrap{pointer-events:none}" +
    ".zu-mascot-hab-wrap{position:absolute;right:2px;bottom:0;width:28px;height:28px;pointer-events:auto;cursor:pointer;touch-action:none;user-select:none;-webkit-app-region:no-drag;z-index:12}" +
    ".zu-mascot-hab-wrap[data-hab-light]::before{content:\"\";position:absolute;left:50%;top:45%;width:42px;height:42px;transform:translate(-50%,-50%);" +
    "border-radius:50%;pointer-events:none;z-index:-1;opacity:0.28;background:radial-gradient(circle,var(--zu-ui-c-accent,var(--color-brand,#fff)) 0%,transparent 72%);animation:zu-hab-glow 4.6s ease-in-out infinite}" +
    ".zu-mascot-hab-wrap[data-hab-light=\"warm\"]::before{background:radial-gradient(circle,var(--zu-ui-c-warning,var(--color-warning,#ff8a30)) 0%,transparent 72%)}" +
    ".zu-mascot-habitat{position:relative;display:block;width:28px;height:28px;image-rendering:pixelated;pointer-events:none}" +
    "@keyframes zu-hab-glow{0%,100%{opacity:0.18;transform:translate(-50%,-50%) scale(0.95)}50%{opacity:0.36;transform:translate(-50%,-50%) scale(1.08)}}" +
    ".zu-mascot-actor{position:absolute;left:0;bottom:-1px;width:72px;height:56px;pointer-events:auto;" +
    "cursor:grab;touch-action:none;-webkit-app-region:no-drag;user-select:none}" +
    ".zu-mascot-actor:active{cursor:grabbing}" +
    ".zu-mascot-actor.is-mini{width:40px;height:36px}" +
    ".zu-mascot-canvas{position:absolute;left:0;bottom:0;width:72px;height:56px;image-rendering:pixelated;pointer-events:none}" +
    ".zu-mascot-actor.is-mini .zu-mascot-canvas{width:40px;height:36px}" +
    ".zu-mascot-fx{position:absolute;left:0;bottom:0;width:100%;height:72px;pointer-events:none;image-rendering:pixelated;z-index:10}" +
    // 自由停放窗口级舞台：覆盖同名单类的基础定位，全窗 fixed、不拦截指针；
    // v779：z 25——高于 composer 区层链（chat-composer-region z-20/10，状态胶囊行所在层），宠物跳到
    // 胶囊行上不再被盖；仍低于 dropdown/modal（30+），菜单/问答卡避让沿用 data-polite 机制（非 z 序）。
    // 不用 --zu-ui-z-sticky 令牌：注册值 20 与 composer 区同层平级，DOM 序定胜负不可靠（活体实证）
    ".zu-mascot-free{position:fixed;left:0;top:0;right:0;bottom:auto;width:auto;height:auto;overflow:visible;z-index:" + ZU_MASCOT_STAGE_LIFT_Z + "}" +   /* 自由停放同在雪景前面（v850）；规则之间不能多留分号——下一条规则的选择子会被并进去、整条被丢弃 */
    /* 升层（v850）：停靠态舞台挂到 body、按宿主矩形镜像几何，层级高于主题图层（30）——否则舞台困在 composer 外壳的
     * z-10/z-20 层叠上下文里，自己的 z-index 调多高都在雪景之下，雪檐会盖住站在状态行上沿的伙伴下半截。 */
    "." + ZU_MASCOT_STAGE_CLS + ".zu-mascot-lift{position:fixed;left:0;top:0;right:auto;bottom:auto;width:0;height:" + ZU_MASCOT_STAGE_H + "px;z-index:" + ZU_MASCOT_STAGE_LIFT_Z + "}";

  function zuMascotRgb(r, g, b, a) {
    return a === undefined ? "rgb" + "(" + r + "," + g + "," + b + ")" : "rgba" + "(" + r + "," + g + "," + b + "," + a + ")";
  }

  function zuMascotHslRgb(h, s, l) {
    h = ((h % 360) + 360) % 360 / 360;
    s = s / 100;
    l = l / 100;
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    var p = 2 * l - q;
    var hue2rgb = function (t) {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    return zuMascotRgb(
      Math.round(hue2rgb(h + 1 / 3) * 255),
      Math.round(hue2rgb(h) * 255),
      Math.round(hue2rgb(h - 1 / 3) * 255)
    );
  }

  var ZU_MASCOT_PROP_PAL = {
    k: zuMascotRgb(156, 149, 140), w: zuMascotRgb(251, 248, 241), c: zuMascotRgb(205, 252, 198),
    g: zuMascotRgb(168, 161, 148), B: zuMascotRgb(91, 143, 185), b: zuMascotRgb(207, 227, 238),
    r: zuMascotRgb(204, 79, 69), y: zuMascotRgb(232, 182, 74), h: zuMascotRgb(20, 20, 19, 0.2),
    d: zuMascotRgb(154, 142, 128), D: zuMascotRgb(111, 140, 166), p: zuMascotRgb(239, 154, 166),
    n: zuMascotRgb(139, 94, 60), l: zuMascotRgb(106, 97, 88), e: zuMascotRgb(120, 113, 106),
    F: zuMascotRgb(158, 51, 36), f: zuMascotRgb(201, 100, 42), Y: zuMascotRgb(224, 162, 60),
    V: zuMascotRgb(255, 241, 220), m: zuMascotRgb(120, 112, 104, 0.55), G: zuMascotRgb(125, 255, 155),
    N: zuMascotRgb(255, 107, 214), W: zuMascotRgb(239, 255, 243), Z: zuMascotRgb(35, 33, 32),
    z: zuMascotRgb(117, 111, 105), A: zuMascotRgb(61, 139, 255), E: zuMascotRgb(214, 232, 255),
    C: zuMascotRgb(39, 83, 168), i: zuMascotRgb(80, 150, 255, 0.78), I: zuMascotRgb(80, 150, 255, 0.32),
    L: zuMascotRgb(255, 59, 48), H: zuMascotRgb(255, 214, 210), P: zuMascotRgb(216, 126, 100),
    M: zuMascotRgb(222, 214, 204), R: zuMascotRgb(255, 59, 79), a: zuMascotRgb(198, 217, 247),
    v: zuMascotRgb(120, 142, 172), K: zuMascotRgb(155, 114, 242), S: zuMascotRgb(63, 127, 92)
  };

  var ZU_MASCOT_PALS = {
    clawd: Object.assign({}, ZU_MASCOT_PROP_PAL, {
      "#": zuMascotRgb(217, 119, 87), s: zuMascotRgb(191, 104, 76), o: zuMascotRgb(20, 20, 19),
      O: zuMascotRgb(217, 119, 87), q: zuMascotRgb(232, 168, 142), Q: zuMascotRgb(241, 203, 187)
    }),
    cat: Object.assign({}, ZU_MASCOT_PROP_PAL, {
      "#": zuMascotRgb(148, 127, 214), s: zuMascotRgb(115, 94, 181), o: zuMascotRgb(20, 20, 19),
      B: zuMascotRgb(106, 143, 214), O: zuMascotRgb(148, 127, 214), q: zuMascotRgb(182, 167, 230), Q: zuMascotRgb(217, 207, 246)
    }),
    dragon: Object.assign({}, ZU_MASCOT_PROP_PAL, {
      "#": zuMascotRgb(215, 223, 239), s: zuMascotRgb(149, 161, 194), o: zuMascotRgb(30, 25, 54),
      O: zuMascotRgb(198, 204, 230), q: zuMascotRgb(191, 189, 230), Q: zuMascotRgb(226, 225, 247),
      U: zuMascotRgb(237, 241, 252), T: zuMascotRgb(163, 165, 214), X: zuMascotRgb(129, 138, 178)
    }),
    whale: Object.assign({}, ZU_MASCOT_PROP_PAL, {
      "#": zuMascotRgb(78, 111, 255), s: zuMascotRgb(52, 80, 207), o: zuMascotRgb(20, 20, 19),
      O: zuMascotRgb(78, 111, 255), q: zuMascotRgb(134, 162, 255), Q: zuMascotRgb(199, 214, 255),
      U: zuMascotRgb(229, 240, 255), T: zuMascotRgb(168, 203, 255), X: zuMascotRgb(56, 189, 248)
    }),
    glm: Object.assign({}, ZU_MASCOT_PROP_PAL, {
      "#": zuMascotRgb(94, 101, 220), s: zuMascotRgb(65, 67, 159), o: zuMascotRgb(20, 20, 35),
      O: zuMascotRgb(94, 101, 220), q: zuMascotRgb(157, 183, 255), Q: zuMascotRgb(224, 238, 255)
    }),
    cowboy: Object.assign({}, ZU_MASCOT_PROP_PAL, {
      "#": zuMascotRgb(217, 119, 87), s: zuMascotRgb(191, 104, 76), o: zuMascotRgb(20, 20, 19),
      H: zuMascotRgb(139, 94, 60), R: zuMascotRgb(166, 116, 78), h: zuMascotRgb(20, 20, 19, 0.18)
    }),
    shades: Object.assign({}, ZU_MASCOT_PROP_PAL, {
      "#": zuMascotRgb(224, 137, 107), s: zuMascotRgb(193, 111, 83), o: zuMascotRgb(20, 20, 19),
      G: zuMascotRgb(20, 20, 19), g: zuMascotRgb(109, 119, 138), w: zuMascotRgb(255, 255, 255), h: zuMascotRgb(20, 20, 19, 0.18)
    }),
    wizard: Object.assign({}, ZU_MASCOT_PROP_PAL, {
      "#": zuMascotRgb(138, 116, 207), s: zuMascotRgb(106, 86, 170), o: zuMascotRgb(20, 20, 19),
      M: zuMascotRgb(92, 75, 158), y: zuMascotRgb(232, 182, 74), b: zuMascotRgb(207, 227, 238), h: zuMascotRgb(20, 20, 19, 0.18)
    })
  };
  ZU_MASCOT_PALS.minicrab = ZU_MASCOT_PALS.cowboy;

  function zuMascotMirror(fr, partW) {
    if (!fr) return null;
    var w = 0, i;
    for (i = 0; i < fr.rows.length; i++) if (fr.rows[i].length > w) w = fr.rows[i].length;
    var rows = [];
    for (i = 0; i < fr.rows.length; i++) {
      var s = fr.rows[i];
      while (s.length < w) s += ".";
      rows.push(s.split("").reverse().join(""));
    }
    return { ox: partW - (fr.ox + w), oy: fr.oy, rows: rows };
  }

  function zuMascotShift(fr, dx, dy) {
    if (!fr || (!dx && !dy)) return fr;
    return { ox: fr.ox + dx, oy: fr.oy + dy, rows: fr.rows };
  }

  function zuMascotRecolor(fr, map) {
    if (!fr) return null;
    return {
      ox: fr.ox, oy: fr.oy,
      rows: fr.rows.map(function (r) { return r.replace(/./g, function (ch) { return map[ch] || ch; }); })
    };
  }

  var ZU_MASCOT_ATLAS = (function () {
    var raw =
      "c.shadow!w12=2,10:12h;w14=1,10:14h|" +
      "c.body!stand=2,0:12#*8;squash=1,2:.12s./14#*6;turnL=2,0:11#s*8;turnR=~turnL|" +
      "c.eyes!open=4,2:o6.o*2;openL=@open,3,2;openR=@open,5,2;half=4,3:o6.o;shut=3,3:oo6.oo;happy=3,2:.o6.o./o.o4.o.o;wide=3,2:oo6.oo*2;blink=3,3:ss6.ss|" +
      "c.legs!stand=2,8:.#.#4.#.#.*2;crouch=2,9:.#.#4.#.#.;tuck=2,8:..#.#..#.#..*2;walkA=2,8:.#.s4.#.s./.#6.#3.;walkB=~walkA;dangle=2,8:.#.#4.#.#./.#.#8.*2;flailA=2,8:#3.#..#3.#/#10.#|" +
      "c.clawL!stub=0,5:##*2;front=0,5:ss*2;up=0,-2:##*2/#.|" +
      "c.clawR!stub=14,5:##*2;front=14,5:ss*2;up=14,-2:##*2/.#;write1=@front,13,6;write2=@front|" +
      "k.ears!stand=2,-1:#10.#/##8.##;nod=@stand,2,0;loaf=@stand,2,2;airplane=0,0:##12.##/3#10.3#|k.body!stand=2,1:12#*7;loaf=1,4:.12s./14#*5;squash=@loaf;turnL=2,1:11#s*7;turnR=~turnL|" +
      "k.eyes!loafShut=3,6:oo6.oo|" +
      "k.paws!none=0,0:;cheer=0,2:#14.#*2;up=0,-1:##12.##*2;write1=13,5:ss*2;write2=13,6:ss*2|" +
      "k.tail!up=14,3:.s/.#*2/##;sway=14,3:.#*2/s#/#.;curl=14,4:##/.#/s#;loaf=14,6:.#*2/s#;puff=14,2:.#/##*2/s#/#.|" +
      "d.ears!stand=1,-1:.T12.T./..XT8.TX..;nod=@stand,1,0;loaf=@stand,1,0;airplane=1,-1:T14.T/.XT10.TX.|" +
      "d.body!stand=2,1:12#*4/3#6U3#/3#6q3#/3#6U3#;squash=1,2:.12s./14#*2/4#6U4#/4#6q4#/4#6U4#;loaf=@squash;turnL=2,1:11#s*4/##6U3#s/##6q3#s/##6U3#s;turnR=~turnL|" +
      "d.legs!stand=2,8:.##6.##.*2;crouch=2,9:.##6.##.;tuck=2,8:..##4.##..*2;walkA=2,8:.##6.ss./.##9.;walkB=~walkA;dangle=2,8:.##6.##./.##9.*2;flailA=2,8:##8.##*2|" +
      "d.paws!none=0,2:X14.X/Xq12.qX/.X12.X.;cheer=0,0:X14.X/Xq12.qX/.XX10.XX.;up=-1,1:XX14.XX/Xqq12.qqX/.XX12.XX.;write1=0,3:X14./Xq11.ss/.X11.ss;write2=0,3:X14./Xq12.ss/.X12.ss;tuck=1,4:X12.X*2|" +
      "d.tail!up=14,4:3.T/..XT/.##./##s.;sway=14,5:3.T/.##T/##s.;curl=14,6:.##T/##s.;loaf=@curl;puff=14,3:3.T/..#T/.##./##s.|" +
      "w.body!stand=2,1:.10#./12#*4/##8U##/#10U#/.#8U#./..8T..;squash=1,3:..10s../.12#./14#*2/##10U##/.#10U#./..10T..;loaf=2,4:.10s./12#*2/##8U##/#10U#/.10T.;turnL=2,1:.9#s./11#s*4/#8U##s/10U#s/.8U#s./..8T..;turnR=~turnL|" +
      "w.paws!none=0,6:.s/ss;flap=0,5:ss/.s;cheer=0,4:ss12.ss/.s12.s.;up=@cheer,0,2;write1=0,5:.s11.ss/ss11.ss;write2=0,6:.s12.ss/ss12.ss;tuck=1,7:s|" +
      "w.tail!up=13,1:..#..#/..4#/3.##./..3#./.3#../##s3.;sway=13,2:3.#..#/..4#./..3#../.3#3./##s4.;curl=13,3:..#.#./..3#./.3#../##s3.;loaf=13,5:..#.#./.3#../##s3.;puff=13,0:..#..#/..4#/..3#./.3#../3#3./##s3.|" +
      "p!glmCode0=0,-6:.A..E.....E..A./A..............A/.A..E.....E..A.;glmCode1=0,-6:.E..A.....A..E./E..............E/.E..A.....A..E.;glmLaptop=10,6:8C/CE5AC/C5EC/8C/8g;glmThink=13,1:.QQ./Q..Q/..Q./..Q.;glmBuild=12,4:.CC../.CAA./.CC../..g../..g..;glmBox=11,5:.6n./n6yn/n2y3n/n6n/.6n.;glmPhones=2,-3:.10C./C10.C/C10.C/C10.C;glmBaton=13,0:3.w/..w./.w../w3.;glmConfetti=1,-5:y..A..r..Q../..r...y...A./.A....Q..r..;dragonFlame0=14,4:.f./YVf/.f.;dragonFlame1=14,3:..fF./.YVfF/VYYfF/.fF..;dragonFlame2=14,3:3.fF./.fYVfF/VYYfF./..fF..;whaleSpout0=5,-3:.B..B./..AA../..BA../..AA..;whaleSpout1=4,-5:.B4.B./B.A..A.B/..AB.BA./3.AA3./3.BA3./3.AA3.;quill1=15,3:..B/.B./k..;quill2=@quill1,16,4;sheet=12,8:6c/ckk3c/6g;laser0=16,7:.p./pRp/.p.;laser1=18,8:.R./RpR;laser2=15,8:pRp/.R.;blueprint=12,2:7B/B4EBB/BE3BEB/B4EBB/BE3BEB/7B;headband=1,1:.12L.L/..10H..L;goalFlame0=4,-7:3.Y3./..fYf../.FfYfF./FfYVYfF;goalFlame1=4,-7:..Y4./.fYf..Y/FfYVYf./.FfYfF.;cloudBig=12,2:..3w../.w3Ew./5wbw/.5b.;bulbOff=5,-8:..gg../.g..g.*2/..cc..;bulbOn=5,-9:y.yy.y/.yVVy./y4Vy/..yy../..cc..;flag0=14,-6:l4A./lAAyA./l4A./l5.*4;flag1=14,-6:l..3A/lAAyAA/l3A../l5.*4;" +
      "habCactus=0,0:3.P3./..lGl../l.lGl../lGlGl.l/..lGlGl/.5n./..3n..;habLamp=0,0:3.yy3./..lYYl../.lYVVYl./.l4Vl./..yVVy../3.zy3./3.z4./..zzy3./.l4zl.;habLantern=0,0:3.kk3./..k..k../..4y../.l.VV.l./.lbVVbl./.lbYYbl./.l.ff.l./..4y../.nyYYyn./.6n.;habCandle=0,0:3.V4./..YV4./..fVf3./..3w3./..wcc3./..wcw3./..wcc.yy/.5y.y/..nyyn..;habCampfire=0,0:5.V../3.Y4./..fVY3./.fYVVf../.FfVYFf./.nnFFnn./z6ez/.z4lz.;habCrystal=0,0:4.E3./3.EAK../.E.EAK../.AKAAK.E/.AKCAKAK/.CKCCKKC/.z3ZKKz/3Zz4Z/.6Z.;habStarjar=0,0:3.nn3./..bnnb../.bEIIEb./.bIVVIb./.bIAEKb./.b.EV.b./.bIiiIb./.bbEEbb./..4b..;habHourglass=0,0:.5n./.nbybn./..byb../3.y3./..byb../.nbybn./.5n.;habCoffee=0,0:..m.m3./3.m.m../..m.m3./.w3nw../.wccwcww/.wccwc.w/.wccwcww/.g4wg.;habBooks=0,0:..rryrr./..r3wr./.BBy4B/.B4wB./4SyySS/S6cS/8S;habVinyl=0,0:6.kk/..4Zk./.ZZrrZk./.ZZyZZg./.6Z./8n/3nkkyyn|" +
      "s!heart=5,-7:.r.r./5r/.3r./..r..;spark=5,-8:..y..*2/5y/..y..*2;z1=10,-6:4k/..k./.k../4k;z2=12,-9:3k/.k./3k;sweat=13,-4:.B./BbB*2/.B.;note=5,-8:..kk./..k.k/..k../3k../kk3.;vein=5,-7:.r.r./rr.rr/5./rr.rr/.r.r.|" +
      "m!cowboy=0,-2:5.6H5./3.10H3./..12R../..12#../..##o6#o##../16#/..12#../3.#.#4.#.#3.;shades=0,0:..12#../..4Gg##g4G../..12G../16#/..12#../3.#.#4.#.#3.;wizard=0,-3:7.MM7./6.MyMM6./5.6M5./..12M../..12#../..##o6#o##../16#/..12#../3.#.#4.#.#3.|" +
      "ma.cowboy!trick=0,-2:4.6H6./..10H4./.12R3./..12#../..##o6#o##../16#/..12#../..#..#4.#..#..|" +
      "ma.shades!trick=0,0:..12#../..GwGGw##GwGGw../..12G../16#/..12#../3.#.#4.#.#3.|" +
      "ma.wizard!trick=0,-3:5.y10./4.yMyMM7./5.6M5./..12M../..12#../..##o6#o##../16#/..12#y./3.#.#4.#.#.y.";
    var out = { c: {}, k: {}, d: {}, w: {}, p: {}, s: {}, m: {}, ma: {} };
    var secs = raw.split("|"), i, j, k;
    for (i = 0; i < secs.length; i++) {
      var sec = secs[i], bi = sec.indexOf("!"), pk = sec.slice(0, bi).split("."), grp = {};
      var items = sec.slice(bi + 1).split(";");
      for (j = 0; j < items.length; j++) {
        var item = items[j], eq = item.indexOf("="), name = item.slice(0, eq), rhs = item.slice(eq + 1);
        var c0 = rhs[0];
        if (c0 === "@" || c0 === "~") {
          var rp = rhs.slice(1).split(","), src = c0 === "~" ? zuMascotMirror(grp[rp[0]], 16) : grp[rp[0]];
          grp[name] = rp[1] !== undefined ? { ox: +rp[1], oy: +rp[2], rows: src.rows } : { ox: src.ox, oy: src.oy, rows: src.rows };
          continue;
        }
        var co = rhs.indexOf(":"), pos = rhs.slice(0, co).split(","), bd = rhs.slice(co + 1), rows = [];
        if (bd) {
          var segs = bd.split("/");
          for (k = 0; k < segs.length; k++) {
            var seg = segs[k], st = seg.indexOf("*"), rRaw = st >= 0 ? seg.slice(0, st) : seg, n = st >= 0 ? +seg.slice(st + 1) : 1;
            var row = rRaw.replace(/(\d+)(.)/g, function (_, cnt, ch) { return new Array(+cnt + 1).join(ch); });
            for (var m = 0; m < n; m++) rows.push(row);
          }
        }
        grp[name] = { ox: +pos[0], oy: +pos[1], rows: rows };
      }
      if (pk.length === 1) out[pk[0]] = grp;
      else out[pk[0]][pk[1]] = grp;
    }
    out.p.thought = { ox: 5, oy: -5, rows: ["E.E.E"] };
    out.p.hammer = { ox: 13, oy: 1, rows: ["kkk.", "kkkc", "..l.", "..l."] };
    out.p.hammerUp = zuMascotShift(out.p.hammer, 0, -2);
    out.p.parcel = { ox: 12, oy: 5, rows: ["nyyyn", "nnynn", "nnynn", "nnnnn"] };
    out.p.glmBuildUp = zuMascotShift(out.p.glmBuild, 0, -2);
    var c = out.c;
    var cat = Object.assign({ shadow: c.shadow, mouth: c.mouth, legs: c.legs }, out.k);
    cat.eyes = Object.assign({}, out.k.eyes);
    for (var ek in c.eyes) {
      if (Object.prototype.hasOwnProperty.call(c.eyes, ek)) {
        cat.eyes[ek] = { ox: c.eyes[ek].ox, oy: c.eyes[ek].oy + 1, rows: c.eyes[ek].rows };
      }
    }
    var foxBody = {};
    Object.keys(cat.body).forEach(function (key) {
      var fr = cat.body[key], rows = fr.rows.slice();
      if (rows.length >= 3 && key !== "loaf" && key !== "squash") {
        rows[0] = rows[0].slice(0, 4) + "QQQ" + rows[0].slice(7);
        rows[1] = rows[1].slice(0, 5) + "Q" + rows[1].slice(6);
        rows[2] = rows[2].slice(0, 4) + "QQQ" + rows[2].slice(7);
      }
      foxBody[key] = { ox: fr.ox, oy: fr.oy, rows: rows };
    });
    var foxEars = Object.assign({}, cat.ears, {
      stand: { ox: 2, oy: -2, rows: ["#..........#", "##........##", "###......###"] },
      nod: { ox: 2, oy: -1, rows: ["#..........#", "##........##", "###......###"] }
    });
    var foxTail = Object.assign({}, cat.tail, {
      up: { ox: 13, oy: 3, rows: ["..QQ", ".Q##", "Q###", ".##s", "##s."] },
      sway: { ox: 13, oy: 4, rows: ["...QQ", "..Q##", ".Q###", "##s.."] },
      curl: { ox: 13, oy: 5, rows: ["..QQ", ".Q##", "##s."] },
      loaf: { ox: 13, oy: 6, rows: ["..QQ", ".Q##", "##s."] },
      puff: { ox: 13, oy: 2, rows: ["..QQ", ".Q##", "Q###", "Q###", ".##s", "##s."] }
    });
    var glm = Object.assign({}, cat, { body: foxBody, ears: foxEars, tail: foxTail });
    var dragon = Object.assign({ shadow: c.shadow, eyes: cat.eyes, mouth: c.mouth }, out.d);
    var whale = Object.assign({ shadow: c.shadow, ears: {}, legs: {}, eyes: Object.assign({}, cat.eyes, { loafShut: { ox: cat.eyes.loafShut.ox, oy: 5, rows: cat.eyes.loafShut.rows } }), mouth: c.mouth }, out.w);
    var miniIds = ["cowboy", "shades", "wizard"];
    for (i = 0; i < miniIds.length; i++) {
      var id = miniIds[i], b = out.m[id];
      out.ma[id].walkB = { ox: b.ox, oy: b.oy, rows: b.rows.slice(0, -1).concat(["..s#.#....#.#s.."]) };
      out.ma[id].blink = zuMascotRecolor(b, { o: "s" });
      // 趴睡压平帧：去帽顶/收腿/闭眼，保留身份元素
      // （牛仔帽檐 H、墨镜 Gg、巫师帽 MM），比站姿矮 1-4 行，配 blink 蹲睡可区分。
      out.ma[id].sleepProne = id === "cowboy"
        ? { ox: 0, oy: 0, rows: ["...HHHHHHHHHH...", "..RRRRRRRRRRRR..", "..############..", "..##s######s##..", "################", "..############..", "..ssssssssssss.."] }
        : id === "shades"
          ? { ox: 0, oy: 1, rows: ["..GGGGg##gGGGG..", "..GGGGGGGGGGGG..", "################", "..ssssssssssss.."] }
          : { ox: 0, oy: 0, rows: ["......MyMM......", ".....MMMMMM.....", "..############..", "..##s######s##..", "################", "..ssssssssssss.."] };
    }
    return { clawd: c, cat: cat, glm: glm, dragon: dragon, whale: whale, minis: out.m, miniAnims: out.ma, props: out.p, syms: out.s };
  })();

  function zuMascotIsMiniKind(kind) {
    return kind === "cowboy" || kind === "shades" || kind === "wizard" || kind === "minicrab";
  }

  function zuMascotReducedMotion() {
    /* v733：宠物系统整体忽略系统「减少动态效果」——甩抛/弹簧/弹弓是主动手势的直接响应，
     * Q 弹/互撞/散步/光晕是伙伴的核心表现力，静态化会让伙伴显得「坏了」（真机实证甩抛链静默消失）。
     * 想要安静：⚙ 物理预设「关闭物理」或关闭像素伙伴。本函数保留为唯一收口，未来若要分级恢复只改这里。
     * 装饰类持续动画的降级仍由性能层（长帧降静态 degraded）独立负责，与无障碍偏好解耦。 */
    return false;
  }

  /* v744 合并：环境层（天气粒子/昼夜四相）仍尊重真实系统偏好——与宠物物理策略分离（P2-03 偏好拆分）。 */
  function zuMascotSystemReducedMotion() {
    /* 全局规则（站长 2026-12-18 裁定）：所有动画忽略系统「减少动态效果」——恒返回 false。 */
    return false;
  }

  function zuMascotBuildLayers(kind, pose, tickIdx, opts) {
    if (zuMascotIsMiniKind(kind)) {
      var mId = kind === "minicrab" ? "cowboy" : kind;
      var anim = ZU_MASCOT_ATLAS.miniAnims[mId] || ZU_MASCOT_ATLAS.miniAnims.cowboy;
      var base = ZU_MASCOT_ATLAS.minis[mId] || ZU_MASCOT_ATLAS.minis.cowboy;
      var fM = tickIdx % 2;
      var mFr = base;
      var mSym = opts && opts.sym ? ZU_MASCOT_ATLAS.syms[opts.sym] : null;
      if (pose === "happy" || pose === "tickle" || pose === "notification" || pose === "idle-wave" || pose === "waking") {
        mFr = fM ? anim.trick : base;
        if (!mSym) mSym = ZU_MASCOT_ATLAS.syms.spark;
      } else if (pose === "walk" || pose === "dangle" || pose === "drag" || pose === "leap") {
        mFr = fM ? anim.walkB : base;
      } else if (pose === "thinking" || pose === "typing" || pose === "building" || pose === "compacting") {
        mFr = fM ? anim.trick : base;
        mSym = pose === "thinking" ? ZU_MASCOT_ATLAS.props.thought : (fM ? ZU_MASCOT_ATLAS.syms.spark : null);
      } else if (pose === "sleep" || pose === "sleeping") {
        mFr = anim.blink;
        mSym = Math.floor(tickIdx / 5) % 2 ? ZU_MASCOT_ATLAS.syms.z2 : ZU_MASCOT_ATLAS.syms.z1;
      } else if (pose === "sleepCrouchStart" || pose === "sleepCrouch" || pose === "sleepCrouchEnd" ||
                 pose === "sleepProneStart" || pose === "sleepProne" || pose === "sleepProneEnd") {
        // Pet 3.0 睡姿三段（smart-pet-animations.md（git 历史） §4，姿态名来自 zuPetAnim.sleepPose）：蹲睡=闭眼下蹲（blink 下沉）、
        // 趴睡=压平帧 sleepProne；start 入睡无 Zzz、loop 熟睡 Zzz（同 sleeping 节拍）、end 醒转抬起
        var slpPh = pose.indexOf("Start") > 0 ? "start" : (pose.indexOf("End") > 0 ? "end" : "loop");
        var proneM = pose.indexOf("Prone") > 0;
        mFr = zuMascotShift(proneM ? (anim.sleepProne || anim.blink) : anim.blink, 0, slpPh === "end" ? 0 : 1);
        mSym = slpPh === "loop" ? (Math.floor(tickIdx / 5) % 2 ? ZU_MASCOT_ATLAS.syms.z2 : ZU_MASCOT_ATLAS.syms.z1) : null;
      } else if (pose === "idle-look" || pose === "idle-laptop" || pose === "poke-left" || pose === "poke-right" || pose === "music" || pose === "conducting" || pose === "chaseDot") {
        mFr = anim.trick;
      } else if (pose === "worry" || pose === "error" || pose === "scared") {
        mFr = fM ? anim.blink : base;
        mSym = ZU_MASCOT_ATLAS.syms.sweat;
      } else if (opts && opts.blink) {
        mFr = anim.blink;
      }
      var mSh = pose === "leap" ? null : ZU_MASCOT_ATLAS.clawd.shadow.w12;
      var dy = (opts && opts.breath) || pose === "squash" ? 1 : 0;
      return [mSh, dy ? zuMascotShift(mFr, 0, dy) : mFr, mSym].filter(Boolean);
    }

    var p = ZU_MASCOT_ATLAS[kind] || ZU_MASCOT_ATLAS.clawd;
    var isWhale = kind === "whale", isFeline = kind === "cat" || kind === "glm" || kind === "dragon" || isWhale;
    var fMod = tickIdx % 2, p4 = tickIdx % 4, p3 = tickIdx % 3;
    var s = {
      shadow: "w12", body: "stand", eyes: "open", legs: isWhale ? null : "stand",
      clawL: isFeline ? null : "stub", clawR: isFeline ? null : "stub",
      ears: isFeline ? "stand" : null, paws: isFeline ? "none" : null,
      tail: isFeline ? ["up", "sway", "curl", "up"][p4] : null,
      prop1: null, prop2: null, sym: opts && opts.sym ? ZU_MASCOT_ATLAS.syms[opts.sym] : null, sink: 0
    };
    if (pose === "idle" || pose === "idle-look" || pose === "chroma") {
      if (pose === "idle-look") s.eyes = p4 < 2 ? "openL" : "openR";
      else if (pose === "chroma") { s.eyes = "happy"; s.ears = "nod"; s.tail = "puff"; }
      else if (opts && opts.blink) s.eyes = "blink";
      else if (opts && opts.glance) s.eyes = opts.glance < 0 ? "openL" : "openR";
      if (opts && opts.breath) { s.sink = 1; if (!isWhale) s.legs = "crouch"; s.shadow = "w14"; }
    } else if (pose === "dragonFlame") {
      if (kind === "dragon") {
        s.body = "turnR"; s.eyes = "happy"; s.ears = "airplane"; s.paws = "cheer";
        s.prop1 = "dragonFlame" + p3; s.sym = ZU_MASCOT_ATLAS.syms.spark;
      } else {
        s.eyes = "wide"; s.ears = isFeline ? "airplane" : null; s.tail = "puff"; s.sym = ZU_MASCOT_ATLAS.syms.sweat;
      }
    } else if (pose === "chaseDot") {
      s.eyes = "wide"; s.ears = isFeline ? "airplane" : null; s.body = fMod ? "squash" : "stand";
      s.legs = isWhale ? null : (fMod ? "walkA" : "stand"); s.tail = "puff";
      s.prop1 = "laser" + p3; s.sym = ZU_MASCOT_ATLAS.syms.spark;
    } else if (pose === "scared") {
      s.eyes = "wide"; s.ears = isFeline ? "airplane" : null; s.legs = isWhale ? null : "tuck"; s.tail = "puff";
      s.sym = ZU_MASCOT_ATLAS.syms.sweat;
    } else if (pose === "idle-wave" || pose === "waking") {
      s.eyes = pose === "waking" && fMod ? "half" : "happy";
      if (isFeline) { s.ears = "nod"; s.paws = fMod ? "up" : "cheer"; s.tail = "puff"; }
      else { s.clawL = fMod ? "up" : "stub"; s.clawR = "up"; }
    } else if (pose === "leap") {
      s.shadow = null;
      s.body = opts && opts.dir === "left" ? "turnL" : "turnR";
      s.legs = isWhale ? null : "tuck";
      if (isFeline) s.tail = "puff";
    } else if (pose === "walk") {
      var b = Math.floor(tickIdx / 2) % 4;
      s.body = opts && opts.dir === "left" ? "turnL" : "turnR";
      if (isWhale) { s.paws = b < 2 ? "flap" : "none"; s.tail = b < 2 ? "puff" : "sway"; if (b % 2 === 0) s.sink = -1; }
      else { s.legs = ["walkA", "stand", "walkB", "stand"][b]; if (b % 2 === 0) s.sink = 1; s.tail = b < 2 ? "up" : "sway"; }
    } else if (pose === "write" || pose === "typing" || pose === "idle-laptop" || pose === "building" || pose === "thinking" || pose === "compacting") {
      s.legs = isWhale ? null : "crouch"; s.sink = 1;
      s.prop1 = "sheet"; s.prop2 = fMod ? "quill1" : "quill2";
      s.body = fMod ? "stand" : "turnR";
      if (isFeline) { s.ears = fMod ? "stand" : "nod"; s.paws = fMod ? "write1" : "write2"; s.tail = fMod ? "sway" : "curl"; }
      else { s.clawR = fMod ? "write1" : "write2"; }
      if (pose === "thinking") {
        s.eyes = p4 < 2 ? "half" : "open";
        s.prop1 = s.prop2 = null;
        s.sym = zuMascotShift(ZU_MASCOT_ATLAS.props.thought, p4 - 1, 0);
      } else if (pose === "building") {
        s.prop1 = p4 < 2 ? "hammer" : "hammerUp"; s.prop2 = null;
        s.sym = p4 === 0 ? ZU_MASCOT_ATLAS.syms.spark : null;
      } else if (pose === "compacting") {
        s.prop1 = "parcel"; s.prop2 = null;
      } else if (!s.sym && p4 === 0) s.sym = ZU_MASCOT_ATLAS.syms.spark;
    } else if (pose === "music" || pose === "conducting") {
      s.eyes = "happy";
      if (isFeline) { s.ears = fMod ? "nod" : "stand"; s.paws = fMod ? "cheer" : "none"; s.tail = fMod ? "sway" : "puff"; }
      else { s.clawL = fMod ? "up" : "front"; s.clawR = fMod ? "front" : "up"; }
      s.sym = ZU_MASCOT_ATLAS.syms.note;
    } else if (pose === "happy" || pose === "tickle" || pose === "notification") {
      s.eyes = "happy";
      if (isFeline) { s.ears = fMod ? "nod" : "stand"; s.paws = "cheer"; s.tail = fMod ? "up" : "puff"; }
      else { s.body = fMod ? "squash" : "stand"; s.legs = fMod ? "crouch" : "stand"; s.clawL = "up"; s.clawR = "up"; }
      if (isWhale) s.prop1 = fMod ? "whaleSpout1" : "whaleSpout0";
      if (!s.sym) s.sym = pose === "notification" ? ZU_MASCOT_ATLAS.syms.spark : ZU_MASCOT_ATLAS.syms.heart;
    } else if (pose === "poke-left" || pose === "poke-right") {
      s.body = pose === "poke-left" ? "turnR" : "turnL";
      s.eyes = fMod ? "half" : "wide";
      if (isFeline) { s.ears = "nod"; s.tail = "puff"; }
      else { s.clawL = pose === "poke-left" ? "up" : "stub"; s.clawR = pose === "poke-right" ? "up" : "stub"; }
    } else if (pose === "sleep" || pose === "sleeping") {
      s.shadow = "w14";
      if (kind === "cat" || kind === "glm" || isWhale) { s.ears = "loaf"; s.body = "loaf"; s.legs = null; s.eyes = "loafShut"; s.tail = "loaf"; if (isWhale) s.paws = "tuck"; }
      else { s.body = "squash"; s.ears = "loaf"; s.eyes = "shut"; s.legs = "tuck"; s.paws = "tuck"; s.tail = "curl"; }
      s.sym = Math.floor(tickIdx / 5) % 2 ? ZU_MASCOT_ATLAS.syms.z2 : ZU_MASCOT_ATLAS.syms.z1;
    } else if (pose === "sleepCrouchStart" || pose === "sleepCrouch" || pose === "sleepCrouchEnd" ||
               pose === "sleepProneStart" || pose === "sleepProne" || pose === "sleepProneEnd") {
      // Pet 3.0 睡姿三段（smart-pet-animations.md（git 历史） §4，姿态名来自 zuPetAnim.sleepPose；C2 接线时传入）：
      // 蹲睡=蹲坐闭眼（stand+crouch 腿、眼 shut、尾卷、身体下沉）；趴睡=压平伏地（loaf/squash、
      // 耳伏 airplane、前爪收拢 tuck、下沉）；start 入睡眼半闭无 Zzz、loop 熟睡闭眼 + Zzz（同 sleeping
      // 的 floor(tickIdx/5) 节拍）、end 醒转眼半开 + 前爪伸展、不再下沉。
      var slpPh = pose.indexOf("Start") > 0 ? "start" : (pose.indexOf("End") > 0 ? "end" : "loop");
      var proneSlp = pose.indexOf("Prone") > 0;
      s.shadow = "w14";
      s.sink = slpPh === "end" ? 0 : 1;
      if (isFeline) {
        if (proneSlp) {
          s.body = "loaf"; s.ears = slpPh === "loop" ? "airplane" : "loaf"; s.legs = null;
          s.eyes = "loafShut"; s.tail = "curl";
          if (kind === "dragon" || isWhale) s.paws = slpPh === "end" ? "cheer" : "tuck";
        } else {
          s.body = "stand"; s.legs = isWhale ? null : "crouch";
          s.ears = "nod"; s.eyes = slpPh === "loop" ? "shut" : "half"; s.tail = "curl";
          if (kind === "dragon" || isWhale) s.paws = slpPh === "loop" ? "tuck" : (slpPh === "end" ? "cheer" : "none");
          else s.paws = slpPh === "end" ? "cheer" : null;
        }
      } else {
        if (proneSlp) {
          s.body = "squash"; s.legs = "tuck"; s.eyes = slpPh === "loop" ? "blink" : "half";
          s.clawL = "stub"; s.clawR = "stub";
        } else {
          s.body = "stand"; s.legs = "crouch"; s.eyes = slpPh === "loop" ? "shut" : "half";
          s.clawL = s.clawR = slpPh === "start" ? "stub" : (slpPh === "loop" ? "front" : "up");
        }
      }
      if (slpPh === "loop") s.sym = Math.floor(tickIdx / 5) % 2 ? ZU_MASCOT_ATLAS.syms.z2 : ZU_MASCOT_ATLAS.syms.z1;
    } else if (pose === "worry" || pose === "error") {
      s.eyes = fMod ? "half" : "open"; s.legs = isWhale ? null : "tuck"; s.ears = isFeline ? "airplane" : null;
      s.sym = ZU_MASCOT_ATLAS.syms.sweat;
    } else if (pose === "dangle" || pose === "drag") {
      s.shadow = null; s.eyes = "wide"; s.legs = isWhale ? null : (fMod ? "dangle" : "flailA");
      s.clawL = "up"; s.clawR = "up"; s.ears = isFeline ? "airplane" : null; s.tail = "puff";
    } else if (pose === "angry") {
      s.body = fMod ? "squash" : "stand"; s.legs = isWhale ? null : (fMod ? "walkA" : "walkB");
      s.eyes = "half"; s.ears = isFeline ? "airplane" : null; s.tail = "puff";
      s.sym = ZU_MASCOT_ATLAS.syms.vein;
    } else if (pose === "slashPlan") {
      s.body = "turnR"; s.eyes = "happy"; s.prop1 = "blueprint"; s.sym = ZU_MASCOT_ATLAS.syms.spark;
    } else if (pose === "slashGoal") {
      s.body = fMod ? "squash" : "stand"; s.eyes = "happy"; s.prop1 = "headband";
      s.prop2 = fMod ? "goalFlame0" : "goalFlame1"; s.sym = ZU_MASCOT_ATLAS.syms.spark;
    } else if (pose === "slashLearnBulb") {
      s.eyes = fMod ? "happy" : "half"; s.prop1 = fMod ? "bulbOn" : "bulbOff"; s.sym = ZU_MASCOT_ATLAS.syms.spark;
    } else if (pose === "slashCompact") {
      s.body = fMod ? "squash" : "stand"; s.legs = isWhale ? null : "crouch"; s.prop1 = "cloudBig"; s.sym = ZU_MASCOT_ATLAS.syms.spark;
    } else if (pose === "slashTeam") {
      s.eyes = "happy"; s.prop1 = fMod ? "flag1" : "flag0"; s.sym = ZU_MASCOT_ATLAS.syms.spark;
      if (isFeline) { s.ears = "nod"; s.paws = "cheer"; }
      else { s.clawR = "up"; }
    } else if (pose === "peek") {
      s.shadow = null; s.legs = null; s.sink = 3; s.body = "squash"; s.eyes = "half";
      if (isFeline) { s.ears = "nod"; s.tail = "curl"; }
    } else if (pose === "squash") {
      s.shadow = "w14"; s.body = "squash"; s.legs = isWhale ? null : "crouch"; s.eyes = "half"; s.ears = "nod";
    }
    // 小智的工作状态各有道具；猫和白龙的专属按钮保留各自角色的语义。
    if (kind === "glm") {
      if (pose === "idle-laptop" || pose === "typing" || pose === "write") { s.prop1 = "glmLaptop"; s.prop2 = null; }
      else if (pose === "thinking") { s.prop1 = "glmThink"; s.prop2 = null; s.sink = p4 < 2 ? 1 : 0; }
      else if (pose === "building") { s.prop1 = p4 < 2 ? "glmBuild" : "glmBuildUp"; s.prop2 = null; }
      else if (pose === "compacting") { s.prop1 = "glmBox"; s.prop2 = null; }
      else if (pose === "music") { s.prop1 = "glmPhones"; }
      else if (pose === "conducting") { s.prop1 = "glmBaton"; s.paws = fMod ? "up" : "cheer"; }
      else if (pose === "happy") { s.prop1 = "glmConfetti"; }
      else if (pose === "tickle") { s.legs = fMod ? "flailA" : "dangle"; s.body = fMod ? "squash" : "stand"; }
      else if (pose === "drag") { s.paws = fMod ? "up" : "cheer"; }
    }
    if (isWhale && s.sink > 0) { if (s.body === "stand") s.body = "squash"; s.sink = 0; }
    var get = function (dict, key) { return key && dict ? dict[key] || null : null; };
    var sh = function (fr) { return s.sink ? zuMascotShift(fr, 0, s.sink) : fr; };
    var fitGlm = function (fr) {
      if (!fr || kind !== "glm") return fr;
      var width = 0;
      for (var i = 0; i < fr.rows.length; i++) width = Math.max(width, fr.rows[i].length);
      var x = Math.max(-4, Math.min(20 - width, fr.ox));
      var y = Math.max(-7, Math.min(11 - fr.rows.length, fr.oy));
      return { ox: x, oy: y, rows: fr.rows };
    };
    var layers = isFeline
      ? [get(p.shadow, s.shadow), sh(get(p.tail, s.tail)), get(p.legs, s.legs), sh(get(p.body, s.body)), sh(get(p.ears, s.ears)), sh(get(p.eyes, s.eyes)), get(p.paws, s.paws), fitGlm(get(ZU_MASCOT_ATLAS.props, s.prop1)), fitGlm(get(ZU_MASCOT_ATLAS.props, s.prop2)), fitGlm(s.sym)]
      : [get(p.shadow, s.shadow), get(p.legs, s.legs), sh(get(p.body, s.body)), sh(get(p.eyes, s.eyes)), sh(get(p.clawL, s.clawL)), sh(get(p.clawR, s.clawR)), get(ZU_MASCOT_ATLAS.props, s.prop1), get(ZU_MASCOT_ATLAS.props, s.prop2), s.sym];
    if (kind === "glm" && (pose === "glmCode" || (opts && opts.glmCode))) layers.push(fitGlm(get(ZU_MASCOT_ATLAS.props, "glmCode" + (Math.floor(tickIdx / 3) % 2))));
    return layers.filter(Boolean);
  }

  // 回传本帧实际绘制的最上行（画布 px；-1 = 什么都没画）：气泡贴可见头顶用，见 zuMascotHeadTop
  function zuMascotDraw(ctx, kind, pose, tickIdx, opts) {
    if (!ctx) return -1;
    var pal = ZU_MASCOT_PALS[kind] || ZU_MASCOT_PALS.clawd;
    var layers = zuMascotBuildLayers(kind, pose, tickIdx, opts);
    var isMini = zuMascotIsMiniKind(kind);
    var ox = isMini ? 2 : 4, oy = isMini ? 6 : 7, px = isMini ? ZU_MASCOT_MINI_PX : ZU_MASCOT_PX, lf = "";
    var isChroma = kind === "cat" && (pose === "chroma" || (opts && opts.chroma));
    var top = -1;
    for (var li = 0; li < layers.length; li++) {
      var part = layers[li];
      for (var ry = 0; ry < part.rows.length; ry++) {
        var row = part.rows[ry], py = (oy + part.oy + ry) * px;
        for (var rx = 0; rx < row.length; rx++) {
          var ch = row[rx];
          if (ch === "." || ch === " ") continue;
          var col = pal[ch];
          if (!col) continue;
          if (isChroma && (ch === "#" || ch === "s" || ch === "O" || ch === "q" || ch === "Q")) {
            var hue = (tickIdx * 20 + rx * 16 + ry * 12) % 360;
            var light = ch === "s" ? 56 : 72;
            var rc = zuMascotHslRgb(hue, 88, light);
            if (rc !== lf) { ctx.fillStyle = rc; lf = rc; }
            ctx.fillRect((ox + part.ox + rx) * px, py, px, px);
            if (top < 0 || py < top) top = py;
            continue;
          }
          var run = 1;
          while (rx + run < row.length && row[rx + run] !== "." && row[rx + run] !== " " && pal[row[rx + run]] === col) run++;
          if (col !== lf) { ctx.fillStyle = col; lf = col; }
          ctx.fillRect((ox + part.ox + rx) * px, py, px * run, px);
          if (top < 0 || py < top) top = py;
          rx += run - 1;
        }
      }
    }
    // 趣味彩蛋：≥3 层高塔的塔顶伙伴头戴像素小王冠（金底＋红宝石，仅头顶留白充足时绘制，避免盖住巫师帽尖）
    if (opts && opts.crown && top >= 0) {
      var cw = 7 * px, ch = 4 * px;
      if (top >= ch + px) {
        var cx = Math.round(((isMini ? 20 : 36) - cw / 2) / px) * px;
        var cy = top - ch - px;
        var crownRows = ["G..G..G", "GG.G.GG", "GGRGRGG", "BBBBBBB"];
        var crownCols = {
          G: zuMascotHslRgb(44, 91, 62),
          R: zuMascotHslRgb(352, 98, 67),
          B: zuMascotHslRgb(38, 80, 40)
        };
        for (var cry = 0; cry < crownRows.length; cry++) {
          var cr = crownRows[cry];
          for (var crx = 0; crx < cr.length; crx++) {
            var cc = crownCols[cr[crx]];
            if (!cc) continue;
            if (cc !== lf) { ctx.fillStyle = cc; lf = cc; }
            ctx.fillRect(cx + crx * px, cy + cry * px, px, px);
          }
        }
        top = cy;
      }
    }
    return top;
  }

  // 伙伴可见头顶（相对 actor 盒顶的 px；读不到按盒顶 0）：气泡贴头顶用（05-pet-companion-stage 与
  // 本分片的事实气泡共用锚点口径）。原生像素伙伴取最近一帧实际绘制的最上行——待机精灵只占 72×56 盒子的下半段，
  // 按盒顶放气泡会飘在半空；第三方图集伙伴取 idle 首帧不透明包围盒顶（画布顶与盒顶同高）。
  function zuMascotHeadTop(actor) {
    var top = -1;
    try {
      if (actor && actor.adapter && typeof actor.adapter.geo === "function") {
        var g = actor.adapter.geo();
        if (g && isFinite(g.collisionOffsetY)) top = g.collisionOffsetY;
      } else if (actor && isFinite(actor.drawnTop)) {
        top = actor.drawnTop;
      }
    } catch (e) { return 0; }
    return top > 0 ? top : 0;
  }

  var zuMascotStyleEl = null;
  var zuMascotTimer = 0;
  var zuMascotTickIdx = 0;
  var zuMascotHabitatIdx = -1;    // 昼夜摆件手动款（-1=自动时段池；0..10=锁定的手动款；LS zusage3.mascotHabIdx）
  var zuMascotTickDebt = 0;       // 静默长拍欠账：tick 入口一次性补进 TickIdx，mod30/呼吸/摆件相位与墙面时钟对齐
  var zuMascotQuietNext = false;  // 上一拍全体舞台几何隐藏且无预览/自由舞台：下一次续约降为 1s 长拍
  var zuMascotStages = typeof Map === "function" ? new Map() : null;
  var zuMascotGlobalListeners = [];
  var zuMascotPreviewRec = null;
  // ---------- 第三方宠物接线 ----------
  // 配置唯一真值在主进程（经 zuPetClient），渲染端不写第二真值；zusage3.mascot* 旧四键语义不变。
  var zuMascotPetWatchOn = false;      // 能力门内才会开启的配置订阅（幂等）
  var zuMascotPetUnsub = null;
  var zuMascotPetUiOn = false;         // sprite actor 存在期间才挂的 window 级监听（blur 收拖拽 + reduced 变化）
  var zuMascotPetUiListeners = [];
  var zuMascotTurnKeys = [];           // sid:turnId 幂等账本（有界 32）：原生庆祝与 sprite 庆祝共用
  var zuMascotTurnSeen = { };
  var ZU_MASCOT_FREE_SID_MAX = 32;     // 自由停放 bySid 上限，超出淘汰最旧
  var zuMascotFreeRec = null;          // 自由停放窗口级舞台（placement:"free" 时唯一）
  var zuMascotFreeHost = null;         // 自由停放礼貌避让/输入矩形所锚定的活动输入卡 host
  var zuMascotFreeResetPending = false; // 调用 zuMascotFreeReset 后在下一拍重铺全部自由停放 actor
  var zuMascotFreePosCount = 0;        // 上一次观测到的 freePositions 键数（检测跨窗 >0 -> 0 重置）
  var zuMascotWinW = 0;
  var zuMascotWinH = 0;
  /* Pet 3.0 行为接线状态（C-integration §6/§5/§7）：键盘 T/S 的悬停 actor、本次代际打开的右键菜单
   * 归属（actor 销毁时关菜单）与让位中的舞台 rec；均为引用/布尔，顶层零副作用。 */
  var zuMascotHoverActor = null;
  var zuMascotMenuActor = null;
  var zuMascotMenuRec = null;
  /* PC4 Beta（X06/X09 替换面）：V2 睡眠投影、总拍、环境层与事实气泡状态。睡眠权威在
   * ZU_PC4_RUNTIME（引擎经 runtime 下发 setSleepPhase），本表只是渲染投影；手动睡眠意图经
   * requestSleepIntent 上报（08-bridge 钩子转 runtime → engine sleep.intent），纯 hover 不写这张表。
   * 事实气泡（zuMascotFact）是菜单/额度中性短句的最小直绘通道，到期摘除挂既有总拍。均为引用/布尔。 */
  var zuMascotPc4Sleep = { };          // petKey → { intent:"manual"|"auto", phase:awake|doze|enter|loop|exit }
  var zuMascotPc4Pump = null;          // runtime.start 注入的 V2 总拍
  var zuMascotSleepIntentHook = null;  // 08-bridge 登记：requestSleepIntent → runtime（缺席只做本地投影）
  var zuMascotEnvFx = null;            // A06 env-scene 实例（pc4CreateEnvFx → {mount,update,dispose}，单窗口单层）
  var zuMascotEnvFxHost = null;        // 当前挂载宿主舞台元素（统一场景所有；仅真实宿主变化才迁移）
  var zuMascotEnvFxHostRec = null;     // 挂载宿主 rec（用于宿主本地坐标投影与合法性复查）
  var zuMascotEnvFxRetryAt = 0;        // 挂载失败（layer-busy 等）的 1s 重试节流
  var zuMascotEnvFxRegionLast;         // 上次下发的区域（undefined=未下发/挂载迁移后强制重发）
  var zuMascotEnvFxRegionMode = null;  // 上次区域模式（true=setRegion / false=clearRegion）
  var zuMascotEnvFxInert = false;      // 挂载宿主被 inert 工作区根覆盖的缓存位（帧探针只读缓存，不做全局查询）
  var zuMascotEnvWinW = 0;             // 统一场景侧窗口尺寸缓存（变化即失效标题栏实测缓存）
  var zuMascotEnvWinH = 0;
  var zuMascotEnvFxWx = null;          // F-P1-1：最近一次 weather-get 快照（env-fx 的 view 喂入源；D4 snapshot 形状）
  var zuMascotEnvFxWxPlaceKey = null;  // PE-011：快照对应地点身份键（placeId 优先，字符串城市兜底；同名换点即弃）
  var zuMascotEnvFxWxCacheGen = 0;     // D+ F11：缓存接纳时的配置代际
  var zuMascotEnvFxWxGen = 1;          // D+ F11：有效天气配置代际（语义变化即 bump；接缝+指纹双捕获）
  var zuMascotEnvFxWxFp = null;        // D+ F11：上一拍天气指纹（scope|consent|placeKey）
  var zuMascotEnvFxWxCfgRev = null;    // D+ F11：上一拍 pc4Revision（吸收接缝对账）
  var zuMascotEnvFxWxAttemptAt = 0;    // 上次 weather-get 发起时刻（到期前 60s 内或失败后 60s 节流）
  var zuMascotEnvFxWxReqSeq = 0;       // D+ §9 请求序号：单调递增；更新请求已发出即旧回包全失效
  var zuMascotEnvFxWxReqGen = 0;       // D+ F11：在途请求发起时的配置代际（仅最新请求回包可过闸，单槽足矣）
  var zuMascotEnvFxWxReqRev = null;    // D+ F11：在途请求发起时的 pc4Revision（null=客户端未暴露）
  var zuMascotFact = { };              // petKey → { el, until }（事实气泡；每 petKey 至多一颗，拍内到期摘除）
  var ZU_MASCOT_PC4_SLP_PHASES = ["awake", "doze", "enter", "loop", "exit"];   // contracts/state-machine.json 词表镜像

  function zuMascotNativeList() {
    // 原六键阵容（键名、顺序、预设语义逐字不变）；预览舞台也只使用原生阵容。
    var r = typeof state === "object" && state && state.mascotRoster ? state.mascotRoster : null;
    if (!r) {
      var m = typeof state === "object" && state && state.mascotMode ? String(state.mascotMode) : "off";
      if (!Object.prototype.hasOwnProperty.call(ZU_MASCOT_MODES, m)) m = "off";
      return ZU_MASCOT_MODES[m];
    }
    var out = [];
    if (r.g) out.push("glm");
    if (r.c) out.push("clawd");
    if (r.k) out.push("cat");
    if (r.d) out.push("dragon");
    if (r.w) out.push("whale");
    if (r.m) out.push("cowboy", "shades", "wizard");
    return out;
  }

  function zuMascotPetSnap() {
    // zuPetClient 分片缺席 / 未探测 / 旧冷主进程时一律按「无第三方」降级，绝不推断。
    if (typeof zuPetClient === "undefined" || !zuPetClient || typeof zuPetClient.get !== "function") return null;
    try { return zuPetClient.get() || null; } catch (e) { return null; }
  }

  function zuMascotEnabledCustom() {
    var snap = zuMascotPetSnap();
    if (!snap || typeof zuPetClient === "undefined" || !zuPetClient || typeof zuPetClient.enabledKeys !== "function") return [];
    try { var keys = zuPetClient.enabledKeys(); return keys && keys.length ? keys : []; } catch (e) { return []; }
  }

  function zuMascotCustomAny() {
    return zuMascotEnabledCustom().length > 0;
  }

  function zuMascotMasterOf() {
    // master = 原生阵容任一在场 || 第三方宠物任一启用。
    var r = typeof state === "object" && state && state.mascotRoster ? state.mascotRoster : null;
    if (r && (r.g || r.c || r.k || r.d || r.w || r.m)) return true;
    return zuMascotCustomAny();
  }

  function zuMascotCapCheck(delta) {
    // 可见 actor 上限：原生 g/c/k/d/w 各 1、m 计 3 个 mini 变体，加已启用第三方宠物数（上限 16，v557 起原 8）。
    // delta = 本次写入即将新增的宠物数（默认 0）：调用方在切换阵容/启用前预检（如第三方启用传 +1），
    // 现状已满 16 时也按 count+delta 拒绝，杜绝 off-by-one 放行第 17 只。
    var count = 0, r = typeof state === "object" && state && state.mascotRoster ? state.mascotRoster : null;
    if (r) count = (r.g ? 1 : 0) + (r.c ? 1 : 0) + (r.k ? 1 : 0) + (r.d ? 1 : 0) + (r.w ? 1 : 0) + (r.m ? 3 : 0);
    count += zuMascotEnabledCustom().length;
    if (typeof delta === "number" && isFinite(delta) && delta > 0) count += delta;
    var max = 16, ok = count <= max, msg = "";
    if (!ok) {
      msg = typeof L === "function"
        ? L("可见宠物上限 16 只，请先让其它宠物休息。", "Up to 16 visible pets — please rest some pets first.")
        : "可见宠物上限 16 只，请先让其它宠物休息。";
    }
    return { ok: ok, count: count, max: max, msg: msg };
  }

  function zuMascotIsSpriteEntry(entry) {
    return !!entry && typeof entry === "object" && entry.kind === "sprite";
  }

  function zuMascotPlacement() {
    var snap = zuMascotPetSnap();
    return snap && snap.config && snap.config.placement === "free" ? "free" : "composer";
  }

  function zuMascotPetConfig() {
    var snap = zuMascotPetSnap();
    return snap && snap.config ? snap.config : null;
  }

  function zuMascotStageKey() {
    // 参与 actor 集重建的配置指纹（scale/radius/look/hover 变化走重建，解码缓存命中零重解码）。
    // 原生阵容必须显式进指纹：任一第三方在场时 zuMascotMode() 坍缩为 "custom"，只看 mode
    // 会让「原生宠物下场/启用」前后指纹不变、舞台不重建——演员滞留台上（v843 GLM 小智不下场根因）。
    var cfg = zuMascotPetConfig() || { };
    return zuMascotMode() + "|" + zuMascotNativeList().join(",") + "|" + zuMascotEnabledCustom().join(",") + "|" + zuMascotPlacement() +
      "|" + (cfg.scalePercent || 100) + "|" + (cfg.radius || 220) + "|" +
      (cfg.lookEnabled === false ? 0 : 1) + "|" + (cfg.hoverEnabled === false ? 0 : 1);
  }

  function zuMascotTurnWas(key) {
    return !!(key && zuMascotTurnSeen[key]);
  }

  function zuMascotTurnRemember(key) {
    if (!key || zuMascotTurnSeen[key]) return;
    zuMascotTurnSeen[key] = 1;
    zuMascotTurnKeys.push(key);
    if (zuMascotTurnKeys.length > 32) {
      var oldest = zuMascotTurnKeys.shift();
      delete zuMascotTurnSeen[oldest];
    }
  }

  function zuMascotTurnKeyOf(meta) {
    // 缺 turnId 的成功一律不庆祝。
    if (!meta || !meta.turnId) return null;
    return (meta.sid || "") + ":" + meta.turnId;
  }

  function zuMascotActiveList() {
    // 原阵容在前、第三方以 sprite 条目追加在后；mode 字符串不受条目形状影响。
    // 跨窗/异步合流兜底上限 16（v557 起原 8）：优先保留原生阵容，超出时截断尾部第三方宠物。
    var out = zuMascotNativeList().slice();
    var keys = zuMascotEnabledCustom();
    if (!keys.length) return out;
    var snap = zuMascotPetSnap();
    var pkgs = snap && snap.packages;
    for (var i = 0; i < keys.length && out.length < 16; i++) {
      var key = keys[i], pkg = null;
      if (pkgs && pkgs.length) {
        for (var j = 0; j < pkgs.length; j++) {
          if (pkgs[j] && pkgs[j].key === key) { pkg = pkgs[j]; break; }
        }
      }
      out.push({ kind: "sprite", key: key, pkg: pkg, format: pkg && pkg.format === 1 ? 1 : 2 });
    }
    return out;
  }

  function zuMascotMode() {
    if (typeof state === "object" && state && state.mascotEnabled === 0) return "off";
    if (zuMascotCustomAny()) return "custom";
    var list = zuMascotNativeList();
    if (list.length === 0) return "off";
    return list.join(",");
  }

  function zuMascotIsEnabled() {
    if (typeof mobileMode !== "undefined" && mobileMode) return false;
    return zuMascotMode() !== "off";
  }

  /* ---------- 昼夜像素摆件（v729 恢复 V1 道具链；开关唯一权威＝pc4 配置 environment.dayNight） ----------
   * 十一款道具（台灯/灯笼/烛火/篝火/水晶/星光罐/仙人掌/沙漏/热咖啡/书堆/黑胶唱片）按本地时段池轮换，
   * 点击摆件手动换款（zusage3.mascotHabIdx 记忆），拖拽挪位（zusage3.mascotHabDrag 记忆）。
   * 旧 localStorage zusage3.mascotHabitat 键废弃不再回读——修复 v1.5.32 开关只喂设置预览、不驱动实景的死键缺陷。 */
  var ZU_MASCOT_HABITATS = ["lamp", "lantern", "candle", "campfire", "crystal", "starjar", "cactus", "hourglass", "coffee", "books", "vinyl"];
  var ZU_MASCOT_HAB_LIGHTS = { lamp: "warm", lantern: "warm", candle: "warm", campfire: "warm", crystal: "prism", starjar: "prism" };
  var ZU_MASCOT_HAB_NAMES_ZH = {
    lamp: "暖光台灯", lantern: "小灯笼", candle: "烛火", campfire: "小篝火", crystal: "棱镜水晶",
    starjar: "星光罐", cactus: "仙人掌", hourglass: "沙漏", coffee: "热咖啡", books: "书堆", vinyl: "黑胶唱片"
  };
  var ZU_MASCOT_HAB_NAMES_EN = {
    lamp: "Warm Lamp", lantern: "Lantern", candle: "Candle", campfire: "Campfire", crystal: "Prism Crystal",
    starjar: "Star Jar", cactus: "Cactus", hourglass: "Hourglass", coffee: "Coffee", books: "Books", vinyl: "Vinyl"
  };

  function zuMascotHabitatEnabled() {
    if (typeof zuPetClient === "undefined" || !zuPetClient || typeof zuPetClient.pc4View !== "function") return false;
    try {
      var v = zuPetClient.pc4View();
      return !!(v && v.environment && v.environment.dayNight === true);
    } catch (eHab) { return false; }
  }

  function zuMascotDrawHabitat(ctx, habMode, tickIdx) {
    if (!ctx) return;
    var key = "hab" + habMode.charAt(0).toUpperCase() + habMode.slice(1);
    var spr = ZU_MASCOT_ATLAS.props[key] || ZU_MASCOT_ATLAS.props.habCactus;
    if (!spr) return;
    ctx.clearRect(0, 0, 28, 28);
    var px = 2, ox = 4, oy = Math.max(1, 13 - spr.rows.length), lf = "";
    for (var ry = 0; ry < spr.rows.length; ry++) {
      var row = spr.rows[ry], py = (oy + ry) * px;
      for (var rx = 0; rx < row.length; rx++) {
        var ch = row[rx];
        if (ch === "." || ch === " ") continue;
        var col = ZU_MASCOT_PROP_PAL[ch];
        if (!col) continue;
        if ((ch === "V" || ch === "Y" || ch === "f") && (tickIdx % 6 === 0)) {
          col = ZU_MASCOT_PROP_PAL.V;
        }
        if (col !== lf) { ctx.fillStyle = col; lf = col; }
        ctx.fillRect((ox + rx) * px, py, px, px);
      }
    }
  }

  function zuMascotResolveHabitatMode(customIdx) {
    if (customIdx >= 0) return ZU_MASCOT_HABITATS[customIdx % ZU_MASCOT_HABITATS.length];
    var h = new Date().getHours();
    var pool = (h >= 21 || h < 6) ? ZU_MASCOT_HABITATS.slice(0, 6)
      : (h < 11) ? ["coffee", "cactus", "books"]
        : (h < 17) ? ["cactus", "coffee", "books", "vinyl", "crystal"]
          : ["lantern", "lamp", "starjar", "candle", "vinyl"];
    return pool[h % pool.length];
  }

  function zuMascotHabitatTitle(habMode) {
    var isEn = typeof state === "object" && state && state.lang === "en";
    var name = (isEn ? ZU_MASCOT_HAB_NAMES_EN : ZU_MASCOT_HAB_NAMES_ZH)[habMode] || habMode;
    return isEn ? ("Habitat prop: " + name + " (click to cycle)") : ("昼夜摆件：" + name + "（点击切换）");
  }

  function zuMascotSyncHabitatEl(rec) {
    if (!rec || !rec.stage) return;
    var want = zuMascotHabitatEnabled() && rec.actors && rec.actors.length > 0;
    if (want && !rec.habWrap && typeof ZU_HAB_PHASE !== "undefined") {   // habitat-core 分片缺席（分片拆跑沙箱）整体 no-op——跨分片常量不可裸引（对齐 env-fx 空转守卫惯例）
      zuMascotCreateHabitatEl(rec, rec.stage);
      if (rec.habWrap && rec.habSyncGround) rec.habSyncGround();   // v743：lift 态新建即对齐当前地面（不等下一次 lift 变化）
    } else if (!want && rec.habWrap) {
      /* v764：habitatCleanup（v745 P1-03 统一 Dispose）内部先置空 rec.habWrap——旧写法随后
       * rec.habWrap.remove 读到 null 抛错被 catch 吞掉，DOM 摘除永不执行（真机实证：开关一次
       * 多一枚孤儿摆件）。先摘局部引用再清，摘 DOM 按局部引用走。 */
      var deadWrap = rec.habWrap;
      if (rec.habitatCleanup) { rec.habitatCleanup(); rec.habitatCleanup = null; }
      try { if (deadWrap.remove) deadWrap.remove(); } catch (e) { }
      rec.habWrap = null;
      rec.habitat = null;
      rec.habitatCtx = null;
    }
  }

  function zuMascotDisplayName(kind) {
    var isEn = typeof state === "object" && state && state.lang === "en";
    var map = isEn ? ZU_MASCOT_NAMES_EN : ZU_MASCOT_NAMES_ZH;
    return map[kind] || map.clawd;
  }

  function zuMascotStepH(base, rider) {
    // sprite 基座只认脚底锚点：骑乘高度 = 不透明包围盒高度（alpha 扫描失败时回退静态换算值）。
    if (base && zuMascotIsSpriteEntry(base.entry)) return Math.max(18, base.spriteH || 60);
    if (!base || zuMascotIsMiniKind(base.kind)) return 16;
    if (rider && zuMascotIsMiniKind(rider.kind)) return base.kind === "whale" ? 14 : 18;
    return base.kind === "whale" ? 22 : 26;
  }

  function zuMascotStackDepth(actor) {
    var d = 1, cur = actor, guard = 0;
    while (cur && cur.stackedOn && guard++ < ZU_MASCOT_TOWER_GUARD) {
      d++;
      cur = cur.stackedOn;
    }
    return d;
  }

  function zuMascotIsDescendant(candidate, ancestor) {
    var cur = candidate, guard = 0;
    while (cur && cur.stackedOn && guard++ < ZU_MASCOT_TOWER_GUARD) {
      if (cur.stackedOn === ancestor) return true;
      cur = cur.stackedOn;
    }
    return false;
  }

  function zuMascotFindTopOfColumn(actors, base) {
    var top = base, changed = true, guard = 0;
    while (changed && guard++ < ZU_MASCOT_TOWER_GUARD) {
      changed = false;
      for (var i = 0; i < actors.length; i++) {
        if (actors[i].stackedOn === top && !actors[i].dragging) {
          top = actors[i];
          changed = true;
          break;
        }
      }
    }
    return top;
  }

  // 双层地面：状态行在（lift＋dock 生效）时，有胶囊遮挡的区间站在胶囊上沿（0）；
  // 两侧无遮挡的空白区间落到输入卡顶缘（lift−queueLift，钳 ≥0 防止排队高盒阶段算出负值把宠物悬到药丸上方）。
  // 行缺席时 0＝舞台底（输入卡顶/队列盒顶），口径不变。
  function zuMascotGroundY(rec, actor, x) {
    if (!rec || !rec.lift || rec.targetLeft == null || rec.targetRight == null) return 0;
    if (x === undefined) x = actor ? actor.x : 0;
    var w = (actor && typeof actor.w === "number") ? actor.w : 0;
    return (x + w > rec.targetLeft && x < rec.targetRight) ? 0 : Math.max(0, rec.lift - (rec.queueLift || 0));
  }

  function zuMascotStartFloorJump(rec, actor, nextX, maxX, now) {
    var fromY = zuMascotGroundY(rec, actor);
    var toY = zuMascotGroundY(rec, actor, nextX);
    if (fromY === toY) return false;
    var dir = nextX > actor.x ? 1 : -1;
    var toX = Math.max(0, Math.min(maxX, nextX + dir * 12));
    if (zuMascotGroundY(rec, actor, toX) !== toY) toX = nextX;
    actor.floorJump = { fromX: actor.x, fromY: fromY, toX: toX, toY: toY, started: now };
    actor.flying = true;
    actor.el.style.transition = "none";
    zuMascotArmPhys();
    return true;
  }

  function zuMascotThinkingWalkFits(rec, actor, dx, stageW) {
    var target = actor.x + dx;
    var maxX = stageW - actor.w - 36;
    var floor = zuMascotGroundY(rec, actor);
    if (target < 0 || target > maxX || zuMascotGroundY(rec, actor, target) !== floor) return false;
    return rec.actors.every(function (peer) {
      if (peer === actor || peer.stackedOn || peer.dragging || peer.flying || zuMascotGroundY(rec, peer) !== floor) return true;
      var peerX = peer.x + (peer.w - actor.w) / 2;
      var peerWalk = peer.thinkingMove ? peer.thinkingMove.dx : 0;
      var gap = (peer.w + actor.w) / 2 - 24;
      return Math.max(actor.x, target) + gap <= peerX + Math.min(0, peerWalk) ||
        Math.min(actor.x, target) - gap >= peerX + Math.max(0, peerWalk);
    });
  }

  function zuMascotStartThinkingMove(rec, actor, cycle, now) {
    if (rec.actors.some(function (peer) { return peer.stackedOn === actor; })) return;
    var dx = 0;
    if (cycle % 2 === 0 && !actor.stackedOn && !actor.userPlaced) {
      var step = (actor.dir === "right" ? 28 : -28) * (cycle % 4 === 0 ? 1 : -1);
      var width = actor.stage.clientWidth || 320;
      if (zuMascotThinkingWalkFits(rec, actor, step, width)) dx = step;
      else if (zuMascotThinkingWalkFits(rec, actor, -step, width)) dx = -step;
    }
    // 附加位移独立于舞台落点，落地和叠塔仍按原有坐标对账。
    actor.thinkingMove = { dx: dx, start: now, duration: dx ? 1800 : 520, x: 0, y: 0 };
    zuMascotArmPhys();
  }

  function zuMascotStopThinkingMove(actor) {
    if (!actor.thinkingMove) return;
    actor.thinkingMove = null;
    actor.el.style.translate = "";
  }

  function zuMascotFindStackTarget(actors, actor, rec) {
    // v670 起自由停放同样参与叠塔：free actor 既找塔也当塔。composer 维持「同地面」过滤；
    // free 舞台无地面概念（GroundY 恒 0），改由竖直邻近门把关——悬在塔顶上方 48px 以上不吸塔，
    // 贴近塔顶（或更低处）松手/落下才算叠。
    var cx = actor.x + actor.w / 2, groundY = zuMascotGroundY(rec, actor);
    var best = null, bestDist = 38;
    for (var i = 0; i < actors.length; i++) {
      var o = actors[i];
      if (o === actor || o.dragging || o.flying || zuMascotIsDescendant(o, actor) ||
          zuMascotGroundY(rec, o) !== groundY) continue;
      var ocx = o.x + o.w / 2;
      var dist = Math.abs(ocx - cx);
      if (dist < bestDist) {
        var top = zuMascotFindTopOfColumn(actors, o);
        if (top !== actor && !top.dragging && zuMascotStackDepth(top) < ZU_MASCOT_MAX_TOWER) {
          if (rec && rec.isFree && actor.y < top.y - zuMascotStepH(top, actor) - 48) continue;
          best = top;
          bestDist = dist;
        }
      }
    }
    return best;
  }

  /* 抽底补位：抽走中间或底层时，上方的直接依赖者自动接管下方的支撑继续叠塔，避免整塔散架 */
  function zuMascotCollapseTowerOnDetach(actors, removed, rec) {
    var under = removed.stackedOn || null;
    removed.stackedOn = null;
    var now = Date.now();
    for (var i = 0; i < actors.length; i++) {
      var a = actors[i];
      if (a.stackedOn === removed) {
        a.stackedOn = under;
        a.squashUntil = now + 420;
        if (!under) {
          if (rec && rec.isFree) {
            // v670 自由停放：失去塔基的新塔基原位接管（钳进安全边界），fx/fy 重归一但不落盘——
            // 用户下次拖动它才按自由停放规则提交位置。
            var fbC = zuMascotFreeBounds(rec, a);
            a.x = Math.max(fbC.x0, Math.min(fbC.x1, a.x));
            a.y = Math.max(fbC.y0, Math.min(fbC.y1, a.y));
            var bwC = Math.max(1, fbC.x1 - fbC.x0), bhC = Math.max(1, fbC.y1 - fbC.y0);
            a.fx = (a.x - fbC.x0) / bwC;
            a.fy = (a.y - fbC.y0) / bhC;
          } else {
            a.y = zuMascotGroundY(rec, a);
          }
          a.el.style.transition = "transform 220ms cubic-bezier(.3,0,.7,1)";
          a.el.style.transform = "translate3d(" + a.x + "px," + a.y + "px,0)";
        }
      }
    }
  }

  function zuMascotSyncTowerPositions(actors, stageW, reduced, rec) {
    var byDepth = actors.slice().sort(function (a, b) {
      return zuMascotStackDepth(a) - zuMascotStackDepth(b);
    });
    var maxStage = Math.max(40, stageW || 320);
    var maxDepth = 1;
    for (var i = 0; i < byDepth.length; i++) {
      var a = byDepth[i];
      var d = zuMascotStackDepth(a);
      if (d > maxDepth) maxDepth = d;
      if (d >= 4 && !a.dragging && !a.flying && rec && !a._tower4Noted) {
        a._tower4Noted = true;
        zuMascotFunCheck(rec, a, "tower_4", Date.now());   // 本函数没有注入时钟，用墙钟（与 zuMascotCollapseTowerOnDetach 同款）
      }
      if (a.dragging || a.flying) {
        a.el.style.zIndex = "30";
        continue;
      }
      if (a.stackedOn) {
        var b = a.stackedOn;
        a.x = Math.max(0, Math.min(maxStage - a.w, Math.round(b.x + (b.w - a.w) / 2)));
        a.y = b.y - zuMascotStepH(b, a);
        // 高塔摇晃封顶：摆幅按 min(d,9) 计，百层塔不放大成甩鞭（v670）
        var sway = (!reduced && d >= 3) ? Math.round(Math.sin(zuMascotTickIdx * 0.42 + d) * (Math.min(d, 9) - 1) * 1.4 * 10) / 10 : 0;
        a.el.style.transform = sway
          ? "translate3d(" + a.x + "px," + a.y + "px,0) rotate(" + sway + "deg)"
          : "translate3d(" + a.x + "px," + a.y + "px,0)";
        a.el.style.zIndex = String(Math.min(29, 2 + d * 2));   // 封顶低于拖拽层 30，深塔不盖住被拖演员
      } else if (rec && rec.isFree) {
        // 自由停放塔基保持停放位（无队列地面概念），只归位层级（v670）
        a.el.style.zIndex = "1";
      } else {
        var groundY = zuMascotGroundY(rec, a);
        if (a.y !== groundY) {
          a.y = groundY;
          a.el.style.transform = "translate3d(" + a.x + "px," + a.y + "px,0)";
        }
        a.el.style.zIndex = "1";
      }
    }
    return maxDepth;
  }

  function zuMascotEnsureStyle() {
    if (typeof document === "undefined") return;
    var st = document.querySelector("style." + ZU_MASCOT_STYLE_CLS);
    if (st && st.getAttribute("data-zusage-mascot-gen") !== String(MY_GEN)) {
      try { st.remove(); } catch (e) { }
      st = null;
    }
    if (!st) {
      st = document.createElement("style");
      st.className = ZU_MASCOT_STYLE_CLS;
      st.setAttribute("data-zusage-mascot-gen", String(MY_GEN));
      st.textContent = ZU_MASCOT_STYLE;
      (document.head || document.documentElement).appendChild(st);
    }
    zuMascotStyleEl = st;
  }

  function zuMascotRemoveStyle() {
    try { if (zuMascotStyleEl && zuMascotStyleEl.parentNode) zuMascotStyleEl.parentNode.removeChild(zuMascotStyleEl); } catch (e) { }
    zuMascotStyleEl = null;
    if (typeof document !== "undefined") {
      try {
        document.querySelectorAll("style." + ZU_MASCOT_STYLE_CLS).forEach(function (el) {
          if (el.getAttribute("data-zusage-mascot-gen") === String(MY_GEN)) el.remove();
        });
      } catch (e) { }
    }
  }

  function zuMascotHostOf(composer) {
    if (!composer || !composer.closest) return null;
    try {
      return composer.closest(".chat-composer-input-surface") || composer.closest("[data-composer-layout]") || composer.parentElement;
    } catch (e) { return composer.parentElement || null; }
  }

  // ---------- 舞台几何缓存（v587 调度预算「调度预算与几何缓存」） ----------
  // 每舞台一份 rec.geo：host/queue/row/按钮的矩形与计算样式只在缓存失效时重读。
  // 失效源：ResizeObserver（舞台/宿主/composer scope 尺寸变化——队列与状态行的出现消失改变 scope 高度）
  // 或 ≥ZU_MASCOT_GEO_RECHECK_MS 兜底对账。RO 回调只置 dirty 并提前唤醒节拍，绝不在回调里读布局。
  function zuMascotGeoAttach(rec) {
    if (!rec || rec.geo) return rec ? rec.geo : null;
    var g = { dirty: true, hr: null, hrAt: 0, scopeEl: null, stageW: null, ro: null };
    rec.geo = g;
    try {
      if (typeof ResizeObserver === "function") {
        var ro = new ResizeObserver(function () {
          if (!rec.geo) return;
          rec.geo.dirty = true;
          zuMascotNudgeTick();
        });
        g.ro = ro;
        if (rec.stage) ro.observe(rec.stage);
        if (rec.host) ro.observe(rec.host);
      }
    } catch (e) { }
    return g;
  }

  function zuMascotRecGeoDispose(rec) {
    if (!rec || !rec.geo) return;
    try { if (rec.geo.ro && typeof rec.geo.ro.disconnect === "function") rec.geo.ro.disconnect(); } catch (e) { }
    rec.geo = null;
  }

  function zuMascotAdjustStage(rec, now) {
    if (rec && rec.isFree) { rec.liftHidden = false; return false; }   // 自由停放无队列/按钮地面概念
    if (!rec || !rec.host || !rec.stage) return false;
    for (var i = 0; i < rec.actors.length; i++) {
      if (rec.actors[i].dragging || rec.actors[i].flying) return !!rec.liftHidden;
    }
    var g = zuMascotGeoAttach(rec);
    if (!(g && g.dirty) && rec.liftCheckAt && now >= rec.liftCheckAt && now - rec.liftCheckAt < ZU_MASCOT_GEO_RECHECK_MS) {
      return !!rec.liftHidden;
    }
    rec.liftCheckAt = now;
    if (g) g.dirty = false;
    /* D+ §7.6 视口投影缓存：舞台视口矩形与宿主标题栏高只在几何对账点读取。
     * 标题栏实测走全局 zuMascotTitlebarH（1s 节流，free/composer 同一口径，不写死 48）。 */
    try {
      if (rec.stage && typeof rec.stage.getBoundingClientRect === "function") {
        var sr0 = rec.stage.getBoundingClientRect();
        g.sr = { x: sr0.x, y: sr0.y };
      }
      g.tb = zuMascotTitlebarH(now);
    } catch (eSr) { }
    var lift = 0, queueLift = 0, hidden = false, host = rec.host, targetLeft = null, targetRight = null;
    var scope = host.closest && host.closest('[data-testid="v4-composer"]');
    var row = scope && scope.querySelector('[data-testid="composer-status-row"]');
    var queue = scope && scope.querySelector('[data-testid="v4-queue"]');
    if (g && g.scopeEl !== scope) {   // scope 换节点（React 重渲染）时换观察目标
      try {
        if (g.ro) {
          if (g.scopeEl) g.ro.unobserve(g.scopeEl);
          if (scope) g.ro.observe(scope);
        }
      } catch (eO) { }
      g.scopeEl = scope;
    }
    var hr = host.getBoundingClientRect && host.getBoundingClientRect();
    if (hr && queue && queue.getClientRects && queue.getClientRects().length) {
      var qr = queue.getBoundingClientRect();
      var qs = typeof getComputedStyle === "function" ? getComputedStyle(queue) : null;
      if ((!qs || (qs.visibility !== "hidden" && qs.display !== "none" && qs.opacity !== "0")) &&
          qr.width > 0 && qr.height > 0 && qr.top < hr.top && qr.bottom > hr.top - 56 &&
          qr.right > hr.left && qr.left < hr.right) {
        queueLift = Math.ceil(hr.top - qr.top + 4);
        lift = queueLift;
        hidden = qr.top - 4 < 56;
      }
    }
    if (row && row.getClientRects && row.getClientRects().length && host.getBoundingClientRect) {
      var rr = row.getBoundingClientRect(), floorTop = hr.top - queueLift;
      var rowStyle = typeof getComputedStyle === "function" ? getComputedStyle(row) : null;
      var rowVisible = !rowStyle || (rowStyle.visibility !== "hidden" && rowStyle.display !== "none" && rowStyle.opacity !== "0");
      var buttons = row.querySelectorAll('[data-status-capsule]'), visible = false, minLeft = Infinity, maxRight = -Infinity, dockN = 0;
      var collectPill = function (b) {
        if (!b || !b.getClientRects || !b.getClientRects().length) return;
        var cls = b.className ? String(b.className) : "";
        if (cls.indexOf("zu-sr-only") >= 0) return;
        var bs = typeof getComputedStyle === "function" ? getComputedStyle(b) : null;
        if (bs && (bs.visibility === "hidden" || bs.display === "none" || bs.opacity === "0" || bs.display === "contents" || bs.position === "absolute" || bs.position === "fixed")) return;
        var br = b.getBoundingClientRect();
        if (br.width > 2 && br.height > 2 && br.right > hr.left && br.left < hr.right) {
          visible = true; dockN++;
          minLeft = Math.min(minLeft, Math.max(hr.left, br.left)); maxRight = Math.max(maxRight, Math.min(hr.right, br.right));
        }
      };
      var walkPillContents = function (node, depth) {
        if (!node || !node.children || depth > 6) return;
        for (var wk = 0; wk < node.children.length; wk++) {
          var ch = node.children[wk];
          var cs = typeof getComputedStyle === "function" ? getComputedStyle(ch) : null;
          if (cs && cs.display === "contents") walkPillContents(ch, depth + 1);
          else collectPill(ch);
        }
      };
      if (rowVisible) {
        for (var j = 0; j < buttons.length; j++) collectPill(buttons[j]);
        // 一并计入插件并入状态行的胶囊与 ⚙ 按钮（display:contents 壳层下钻），防止双层地面下宠物踩穿插件胶囊。
        if (row.children && row.children.length) {
          for (var rj = 0; rj < row.children.length; rj++) {
            var rch = row.children[rj];
            if (rch.getAttribute && rch.getAttribute("data-status-capsule") != null) continue;
            var rcs = typeof getComputedStyle === "function" ? getComputedStyle(rch) : null;
            if (rcs && rcs.display === "contents") walkPillContents(rch, 1);
            else if (rch.getAttribute && rch.getAttribute("data-raxbox-composer-status") === "true") walkPillContents(rch, 1);
            else collectPill(rch);
          }
        }
      }
      if (visible && rr.height > 0 && rr.top < floorTop && rr.bottom > floorTop - 56) {
        lift = Math.max(0, Math.ceil(hr.top - rr.top + 4));
        hidden = rr.top - 4 < 56;
        targetLeft = Math.floor(minLeft - hr.left - 14);
        targetRight = Math.ceil(maxRight - hr.left - 14);
      }
    }
    /* v566 问询/权限确认面板让位：面板卡（data-elicitation-dialog-card，v408 锚点）弹出在输入卡上方时，
     * 舞台跳到面板顶上方 4px——宠物站在问题上沿，不遮挡提问文字；面板顶逼近窗口顶（<56px，与队列同
     * 阈值）时置 hidden（贴顶的视觉隐藏由 zuMascotCheckPolite 负责）。多分栏取与输入卡水平重叠的最低
     * 可见卡（离输入卡最近者）；面板既挂在 composer 上方也覆盖面板内回答输入卡两种 host 形态统一适用。 */
    var elCards = (typeof document !== "undefined" && document.querySelectorAll) ? zuMascotElicitationCards() : null;
    if (elCards && elCards.length && hr && hr.right > hr.left) {
      var bestTop = -1;
      for (var m = 0; m < elCards.length; m++) {
        var ec = elCards[m];
        if (!ec.getClientRects || !ec.getClientRects().length) continue;
        var es = typeof getComputedStyle === "function" ? getComputedStyle(ec) : null;
        if (es && (es.visibility === "hidden" || es.display === "none" || es.opacity === "0")) continue;
        var er = ec.getBoundingClientRect();
        if (er.width <= 0 || er.height <= 0 || er.top >= hr.top) continue;
        if (er.right <= hr.left || er.left >= hr.right) continue;
        if (er.top > bestTop) bestTop = er.top;
      }
      if (bestTop > 0) {
        lift = Math.max(lift, Math.ceil(hr.top - bestTop + 4));
        hidden = hidden || (bestTop - 4 < 56);
      }
    }
    rec.queueLift = queueLift;
    var liftPrev = rec.lift || 0;
    var liftChanged = rec.lift !== lift;
    if (liftChanged) {
      if (!rec.isLifted) rec.stage.style.bottom = lift ? "calc(100% + " + lift + "px)" : "";   // 升层舞台的位置由 zuMascotSyncLift 按 rec.lift 摆，内联 bottom 对它无意义
      rec.lift = lift;
      if (rec.isLifted) zuMascotSyncLift(rec);   // 让位变化即时生效（下面 g.sr 的缓存原点修正假设舞台已位移）
      /* F06：上面 g.sr 读到的是 lift 修改前的舞台矩形——舞台随 lift 上移 delta，缓存原点
       * 同帧修正（不等 1s 兜底/RO），下一拍统一场景投影用的就是已完成的真实位置。 */
      try {
        if (g && g.sr) g.sr.y -= (lift - liftPrev);
      } catch (eSr2) { }
    }
    rec.targetLeft = targetLeft; rec.targetRight = targetRight;
    if (rec.habSyncGround) rec.habSyncGround();   // 摆件随当前地面落位（内部已守卫 drag/spring/drop 与同值早退）
    if (rec.habWrap) habGeomInvalidateFor(rec);   // v748（MINOR-6）：free 舞台同样失效（habGeomInvalidateFor 自带判空）
    /* v705 dock 重映射只认结构性变化（可见胶囊增减 / 行左缘移动 >8px / 新舞台首见自举），且除首见外
     * 单只演员位移 >24px 不搬：ZCode 4.2 会话胶囊宽度随内容抖动（处理中/文件变更计数）、胶囊还会短瞬
     * 消失重现（活体 11 秒采样 0↔161px 闪变实证），旧门（右缘 >8px ＋ dockLeft 复位后首见无条件重映射）
     * 在会话期间频繁触发，把非 userPlaced 宠物按全舞台比例瞬间拉进胶囊区——甩抛拖住宠物时 AdjustStage
     * 冻结、松手「落地」一刻结算累计位移，表现即「落地向右弹飞，片刻后回到原位」（2026-12-09 用户实报，
     * 真机 CDP 复现实证）。dockSeen 只在舞台重建时归零：胶囊闪变重现不算新舞台，重映射一律受位移上限
     * 约束；内容性宽度抖动只记账不搬宠物。 */
    var firstDock = !rec.dockSeen;
    var structureChanged = !!rec.dockSeen && (rec.dockN !== dockN ||
      (rec.dockLeft != null && Math.abs(rec.dockLeft - targetLeft) > 8));
    if (targetLeft !== null && (firstDock || structureChanged)) {
      var stageWidth = rec.stage.clientWidth;
      if (stageWidth > 0) {
        for (var k = 0; k < rec.actors.length; k++) {
          var a = rec.actors[k];
          if (a.userPlaced || a.stackedOn) continue;
          var fullMax = Math.max(0, stageWidth - 36 - a.w);
          var from = Math.max(0, Math.min(fullMax, targetLeft));
          var to = Math.max(from, Math.min(fullMax, targetRight - a.w));
          var nx2 = from + (fullMax ? Math.max(0, Math.min(1, a.x / fullMax)) : 0) * (to - from);
          if (!firstDock && Math.abs(nx2 - a.x) > 24) continue;   // 大位移宁可不动：瞬移即用户实报的「弹飞」
          a.x = nx2;
          a.homeX = a.x;
          a.el.style.transform = "translate3d(" + Math.round(a.x) + "px," + a.y + "px,0)";
        }
      }
      rec.dockLeft = targetLeft; rec.dockRight = targetRight; rec.dockN = dockN; rec.dockSeen = true;
    } else if (targetLeft === null) {
      rec.dockLeft = rec.dockRight = null; rec.dockN = 0;   // dockSeen 保留：胶囊闪变重现不算新舞台
    } else {
      rec.dockRight = targetRight; rec.dockN = dockN;   // 内容性抖动只记账
    }
    /* 站立宠物对账落位：状态行变化（胶囊显隐/增减/热更遗留 y）后，非拖拽/飞行/叠塔的站立宠物
     * 直接对齐当前地面（胶囊上方=0，两侧无遮挡区间=lift−queueLift 非负）。 */
    for (var si = 0; si < rec.actors.length; si++) {
      var sa = rec.actors[si];
      if (!sa || !sa.el || !sa.el.style || sa.dragging || sa.flying || sa.stackedOn) continue;
      var sg = zuMascotGroundY(rec, sa);
      if (sa.y === sg) continue;
      sa.y = sg;
      sa.el.style.transform = "translate3d(" + Math.round(sa.x) + "px," + Math.round(sg) + "px,0)";
    }
    rec.liftHidden = hidden;
    if (g) g.stageW = rec.stage.clientWidth;   // 物理环按此消费舞台宽度，免每帧 clientWidth 强制布局
    return hidden;
  }

  /* 问询卡候选：同一同步总拍内惰性取一次、拍末释放——避让（zuMascotAdjustStage）与贴顶判定（zuMascotCheckPolite）
     同拍各查一次时共用这一份（两处的过滤条件各自保留）；总拍外的直调实时查，不跨拍缓存。 */
  var zuMascotTickCards = null;   // null＝不在总拍里；undefined＝本拍还没查；NodeList＝本拍共享
  function zuMascotElicitationCards() {
    if (zuMascotTickCards === null) return document.querySelectorAll("[data-elicitation-dialog-card]");
    if (zuMascotTickCards === undefined) zuMascotTickCards = document.querySelectorAll("[data-elicitation-dialog-card]");
    return zuMascotTickCards;
  }
  /* forceHide＝本拍几何隐藏（zuMascotAdjustStage 的 liftHidden）：终值必为 hide，跳过菜单/卡片查询、直接按终值写——
     与原先「先按礼貌值写、再被 liftHidden 覆盖成 hide」结果相同，但稳态不再每帧先摘再挂。 */
  function zuMascotCheckPolite(hostEl, stage, forceHide) {
    if (!hostEl || !stage) return;
    if (!forceHide && typeof hostEl.querySelector !== "function") return;
    var mode = forceHide ? "hide" : "";
    if (!mode) try {
      var box = hostEl.closest ? (hostEl.closest("[data-testid=\"agent-input-box\"]") || hostEl) : hostEl;
      if (box && box.querySelector) {
        if (box.querySelector("[role=\"listbox\"],[role=\"option\"],[data-testid=\"slash-command-menu\"]")) mode = "hide";
        else if (box.querySelector("[data-testid=\"interaction-takeover-card\"],[data-testid=\"side-question-panel\"]")) mode = "peek";
      }
      if (!mode && hostEl.parentElement && hostEl.parentElement.querySelector) {
        if (hostEl.parentElement.querySelector("[data-testid=\"interaction-takeover-card\"],[data-testid=\"side-question-panel\"]")) mode = "peek";
      }
      if (!mode && typeof document !== "undefined" && document.querySelectorAll) {
        /* v566 问询面板顶逼近窗口顶（<56px）时上方无处可跳，直接隐藏（正常让位由 zuMascotAdjustStage 负责） */
        var elCards2 = zuMascotElicitationCards();
        for (var q = 0; q < elCards2.length; q++) {
          var ec2 = elCards2[q];
          if (!ec2.getClientRects || !ec2.getClientRects().length) continue;
          var er2 = ec2.getBoundingClientRect();
          if (er2.height > 0 && er2.top - 4 < 56) { mode = "hide"; break; }
        }
      }
    } catch (e) { }
    /* 只在值变化时写（稳态零属性写入）；没有 getAttribute 的桩环境按原样写 */
    var cur = stage.getAttribute ? (stage.getAttribute("data-polite") || "") : mode + "?";
    if (cur === mode) return;
    if (mode) stage.setAttribute("data-polite", mode);
    else stage.removeAttribute("data-polite");
  }

  // ---------- 拖拽统一出口：pointerup / pointercancel /
  // lostpointercapture / window blur / 页面 hidden / dispose / 舞台销毁全部经此结束并释放 capture ----------
  function zuMascotEndDrag(rec, actor, opts) {
    if (!actor || !actor.dragging) return;
    var cancelled = !!(opts && opts.cancel);
    var ev = opts && opts.ev;
    var now = Date.now();
    actor.dragging = false;
    if (typeof actor.dragWinOff === "function") { try { actor.dragWinOff(); } catch (eW) { } }   // 拖拽期的 window 指针对随手势结束解绑
    actor.springMode = false;
    actor.dragLastCX = null;   // 增量基准随手势结束归零，下次 onDown 重起算
    actor.dragLastCY = null;
    // 弹弓在途态：先留档再清（拖动分支判 sling），取消出口一并拆 UI、清候选（§10）
    var slingWas = actor.slingPull === true && actor.slingAnchor ? true : false;
    var slingAnchorSaved = actor.slingAnchor;
    actor.slingCandidate = false;
    actor.slingPull = false;
    actor.slingAnchor = null;
    zuMascotSlingUiRemove(actor);
    if (actor.captureId != null) {
      try { if (actor.el.releasePointerCapture) actor.el.releasePointerCapture(actor.captureId); } catch (eR) { }
      actor.captureId = null;
    }
    if (actor.adapter) { try { actor.adapter.dragEnd(now, { cancel: cancelled }); } catch (eD) { } }
    var isSprite = zuMascotIsSpriteEntry(actor.entry);
    var el = actor.el, stage = actor.stage;
    if (!actor.dragMoved) {
      if (!cancelled) {
        el.style.transition = "";
        actor.clicks = actor.clicks.filter(function (t) { return now - t <= 450; });
        actor.clicks.push(now);
        if (actor.clicks.length >= 4) {
          actor.clicks = [];
          actor.pokeStreak = 0;
          actor.tickleUntil = now + 1280;
          actor.happyUntil = now + 1600;
          if (isSprite) {
            zuMascotSpriteCheer(actor, "jumping", now);
          } else {
            actor.sym = "heart";
            if (actor.kind === "cat") actor.chromaUntil = now + 12000;
            if (actor.kind === "glm") actor.glmCodeUntil = now + 12000;
          }
          // 趣味彩蛋：逗笑一只时，旁边 96px 内（同高度带 ≤72px）清醒且空闲的同台伙伴会被感染一起起哄开心
          if (rec && Array.isArray(rec.actors)) {
            for (var pi = 0; pi < rec.actors.length; pi++) {
              var pr = rec.actors[pi];
              if (!pr || pr === actor || pr.dragging || pr.flying || pr.asleep || zuMascotPhysManualAsleep(pr)) continue;
              if (Math.abs((pr.x || 0) - (actor.x || 0)) > 96) continue;
              if (Math.abs((pr.y || 0) - (actor.y || 0)) > 72) continue;
              if (zuMascotIsSpriteEntry(pr.entry)) {
                var pAn = pr.adapter && pr.adapter.animator;
                if (pAn && pAn.base === "idle" && !pAn.ext) {
                  pr.happyUntil = Math.max(pr.happyUntil || 0, now + 1000);
                  pr.bumpUntil = Math.max(pr.bumpUntil || 0, now + 700);
                  zuMascotSpriteCheer(pr, "waving", now);
                }
              } else if (!rec.taskPose && now >= (pr.angryUntil || 0)) {
                pr.happyUntil = Math.max(pr.happyUntil || 0, now + 1000);
                pr.bumpUntil = Math.max(pr.bumpUntil || 0, now + 700);
                pr.sym = "heart";
              }
            }
          }
          zuMascotShakeTower(rec, actor, now);
          zuMascotFunCheck(rec, actor, "tickle", now);
          zuMascotFunCheck(rec, actor, "late_night", now);
        } else if (!isSprite) {
          actor.pokeStreak = (now - (actor.lastPokeAt || 0) < 3000) ? (actor.pokeStreak + 1) : 1;
          actor.lastPokeAt = now;
          if (actor.pokeStreak >= 6) {
            actor.pokeStreak = 0;
            actor.angryUntil = now + 2600;
          } else {
            var rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
            var cx = ev && ev.clientX !== undefined ? ev.clientX : actor.dragStartX;
            var isLeft = rect && rect.width ? (cx - rect.left) < rect.width / 2 : (actor.idx % 2 === 0);
            actor.pokePose = isLeft ? "poke-left" : "poke-right";
            actor.pokeUntil = now + 800;
            actor.happyUntil = now + 1400;
            actor.sym = "heart";
            zuMascotShakeTower(rec, actor, now);
            zuMascotFunCheck(rec, actor, "late_night", now);
          }
        } else {
          // 第三方精灵单点轻拍：短挥手互动 + 夜间成就检测
          zuMascotSpriteCheer(actor, "waving", now);
          zuMascotShakeTower(rec, actor, now);
          zuMascotFunCheck(rec, actor, "late_night", now);
        }
      }
      if (actor.grabbedThinkingMove) el.style.transform = "translate3d(" + actor.x + "px," + actor.y + "px,0)";
    } else {
      actor.userPlaced = true;
      var thrown = false;
      var zphys = zuMascotPhysCfg();
      // 新物理甩抛/弹弓：速度一律轨迹模型 px/s，边界换算 px/tick。
      // v732：甩抛/弹弓是用户主动手势的直接响应（非持续装饰动画），不被静默拦截
      // （此前整条甩抛链连同撞墙回弹一起消失，真机实证；2026-12-18 起全局忽略减少动效）；
      // 要彻底关掉动效仍可用 ⚙ 物理预设「关闭物理」。装饰/持续动画（Q 弹、互撞 squash、
      // 光晕、天气粒子等）的 reduced 门全部保留。
      if (!cancelled && zuMascotPhysOn(rec) && zphys.enabled !== false) {
        var vel = null;
        if (slingWas) {
          var pw = zuPetPhysSlingPower(slingAnchorSaved,
            { x: actor.x + actor.w / 2, y: actor.y + (actor.boxH || 56) / 2 },
            actor.w, zuPetPhysPreset(zphys.preset));
          if (zphys.slingshot !== false) vel = { vx: pw.vx, vy: pw.vy };
        } else {
          var rv = zuPetPhysReleaseVelocity(actor.moveSamples, zuMascotPhysNow());
          if (rv.vx || rv.vy) vel = rv;
        }
        if (vel && Math.hypot(vel.vx, vel.vy) >= ZU_PET_PHYS_DEAD_ZONE) {
          var vxT = Math.max(-27, Math.min(27, vel.vx * 16.6 / 1000));
          var vyT = Math.max(-30, Math.min(10, vel.vy * 16.6 / 1000));
          if (rec.isFree) {
            // free 默认不甩抛（B5 裁决）：显式 freeThrow 且可用空间足够才起飞
            if (zphys.freeThrow === true && zuMascotFreeSpaceOk(rec, actor)) {
              zuMascotStartFlight(rec, actor, vxT, vyT, now, true);
              thrown = true;
            }
          } else {
            zuMascotStartFlight(rec, actor, vxT, vyT, now, false);
            thrown = true;
          }
        }
      }
      if (!thrown && !cancelled && !rec.isFree && (rec.isPreview || zphys.enabled === false)) {
        // 旧甩抛（px/tick 模型）仅在预览或 physics.enabled=false 时保留（§4）
        var s0 = actor.moveSamples[0], s1 = actor.moveSamples[actor.moveSamples.length - 1];
        var dt = s0 && s1 ? Math.max(16, s1.t - s0.t) : 100;
        var vx = s0 && s1 ? ((s1.x - s0.x) / dt) * 16 : 0;
        var vy = s0 && s1 ? ((s1.y - s0.y) / dt) * 16 : 0;
        if (actor.y < zuMascotGroundY(rec, actor) - 12 || Math.abs(vx) > 1.8 || vy < -1.8) {
          actor.flying = true;
          actor.vx = Math.max(-14, Math.min(14, vx));
          actor.vy = Math.max(-12, Math.min(4, vy));
          actor.rot = Math.max(-22, Math.min(22, Math.round(actor.vx * 1.4)));
          el.style.transition = "none";
          zuMascotArmPhys();
          thrown = true;
        }
      }
      if (thrown) {
        if (rec.isPreview) zuMascotRenderPreview();
        else zuMascotRenderStage(rec);
        return;
      }
      actor.homeX = actor.x;
      if (rec.isFree) {
        // 自由停放（v670 起支持叠塔）：贴近塔顶松手即上塔（不落盘，位置随塔走）；否则落点即当前
        // 位置（已在安全边界内钳位），每次拖拽至多一次配置写入；被
        // blur/pointercancel/lostpointercapture/hidden/dispose 取消时不落盘也不上塔。
        var stackT = !cancelled ? zuMascotFindStackTarget(rec.actors, actor, rec) : null;
        if (stackT) {
          zuMascotStopThinkingMove(stackT);
          var fbS = zuMascotFreeBounds(rec, actor);
          actor.stackedOn = stackT;
          actor.x = Math.max(fbS.x0, Math.min(fbS.x1, Math.round(stackT.x + (stackT.w - actor.w) / 2)));
          actor.y = stackT.y - zuMascotStepH(stackT, actor);
          actor.squashUntil = now + 450;
          el.style.transition = "transform 220ms cubic-bezier(.3,0,.7,1)";
          el.style.transform = "translate3d(" + actor.x + "px," + actor.y + "px,0)";
        } else {
          actor.stackedOn = null;
          actor.squashUntil = now + 450;
          el.style.transition = "transform 220ms cubic-bezier(.3,0,.7,1)";
          el.style.transform = "translate3d(" + Math.round(actor.x) + "px," + Math.round(actor.y) + "px,0)";
          if (!cancelled) zuMascotFreeSave(rec, actor);
        }
      } else {
        var target = zuMascotFindStackTarget(rec.actors, actor, rec);
        if (target) {
          zuMascotStopThinkingMove(target);
          actor.stackedOn = target;
          actor.walkSteps = 0;
          var maxStage = Math.max(40, (stage.clientWidth || 240) - actor.w);
          actor.x = Math.max(0, Math.min(maxStage, Math.round(target.x + (target.w - actor.w) / 2)));
          actor.y = target.y - zuMascotStepH(target, actor);
          actor.squashUntil = now + 450;
          el.style.transition = "transform 220ms cubic-bezier(.3,0,.7,1)";
          el.style.transform = "translate3d(" + actor.x + "px," + actor.y + "px,0)";
        } else {
          actor.stackedOn = null;
          actor.y = zuMascotGroundY(rec, actor);
          actor.squashUntil = now + 450;
          el.style.transition = "transform 220ms cubic-bezier(.3,0,.7,1)";
          el.style.transform = "translate3d(" + actor.x + "px," + actor.y + "px,0)";
        }
      }
    }
    if (rec.isPreview) zuMascotRenderPreview();
    else zuMascotRenderStage(rec);
  }

  function zuMascotCancelAllDrags(cancelled) {
    // window blur / 页面 hidden / dispose / 菜单打开 的全量收口：逐舞台结束在拖拽的 actor，
    // 并把飞行中的 actor 一律安全落定（不落盘）、拆弹弓 UI、清弹弓候选。
    var sweep = function (rec) {
      if (!rec || !rec.actors) return;
      for (var i = rec.actors.length - 1; i >= 0; i--) {
        var a = rec.actors[i];
        if (a && a.dragging) zuMascotEndDrag(rec, a, { cancel: cancelled !== false });
        if (a && a.flying && !a.dragging) zuMascotSettleFlight(rec, a, true);
        if (a) zuMascotSlingUiRemove(a);
      }
    };
    if (zuMascotStages) zuMascotStages.forEach(sweep);
    sweep(zuMascotFreeRec);
    sweep(zuMascotPreviewRec);
    zuMascotPhysDiag(0, 0);
  }

  function zuMascotActorHover(actor, inside) {
    // 悬停只喂给 sprite adapter（原生宠物的随机 idle-wave 保持原样）；hoverEnabled=false 或窗口失焦不喂 inside。
    // Pet 3.0：悬停 actor 是键盘 T/S 的门（C-integration §6），enter/leave 在此维护，cleanup 同步清空。
    if (!actor) return;
    if (inside) zuMascotHoverActor = actor;
    else if (zuMascotHoverActor === actor) zuMascotHoverActor = null;
    if (!actor.adapter) return;
    var cfg = zuMascotPetConfig();
    var allow = !!inside && !(cfg && cfg.hoverEnabled === false) && !zuMascotWinBlurred();
    try { actor.adapter.hover(allow, Date.now()); } catch (e) { }
  }

  function zuMascotBhvModalOpen() {
    // Pet 3.0 键盘门的 modal 判定：设置面板只认打开态——它首次打开后节点常驻 DOM（关闭只摘 .open），
    // 按节点在否判会让 T/S 在用户开过一次设置后永久失效（隔离实例实证）。
    try {
      return !!(typeof document !== "undefined" && document.querySelector &&
        (document.querySelector(".zusage-panel.zu-settings.open") || document.querySelector(".zu-compact-dlg") ||
         document.querySelector(".zu-pet3-dlg")));
    } catch (e) { return false; }
  }

  function zuMascotDiagActors() {
    // 诊断探针 actorCount 归本分片维护（合同 §10.2）：原地更新，不替换 __zusageDiag 引用。
    try {
      if (typeof zuPetDiagEnsure === "function") zuPetDiagEnsure();   // sprite 分片在场时先保证探针对象已挂
      var n = 0;
      if (zuMascotStages) zuMascotStages.forEach(function (rec) { n += rec.actors ? rec.actors.length : 0; });
      if (zuMascotFreeRec && zuMascotFreeRec.actors) n += zuMascotFreeRec.actors.length;
      if (typeof window !== "undefined" && window && window.__zusageDiag && window.__zusageDiag.pet) {
        window.__zusageDiag.pet.actorCount = n;
      }
    } catch (e) { }
  }

  function zuMascotSpriteCount() {
    var n = 0;
    if (zuMascotStages) zuMascotStages.forEach(function (rec) {
      for (var i = 0; i < rec.actors.length; i++) if (rec.actors[i].entry) n++;
    });
    if (zuMascotFreeRec && zuMascotFreeRec.actors) {
      for (var j = 0; j < zuMascotFreeRec.actors.length; j++) if (zuMascotFreeRec.actors[j].entry) n++;
    }
    return n;
  }

  function zuMascotReducedBroadcast() {
    var v = zuMascotReducedMotion(), now = Date.now();
    var walk = function (rec) {
      if (!rec || !rec.actors) return;
      for (var i = 0; i < rec.actors.length; i++) {
        var ad = rec.actors[i] && rec.actors[i].adapter;
        if (ad) { try { ad.setReduced(v, now); } catch (e) { } }
      }
    };
    if (zuMascotStages) zuMascotStages.forEach(walk);
    walk(zuMascotFreeRec);
    walk(zuMascotPreviewRec);
  }

  function zuMascotPetUiSync() {
    // 性能预算（§11）：sprite actor 存在期间才挂 window blur / reduced-motion 监听，清零即摘。
    var need = zuMascotSpriteCount() > 0;
    if (need === zuMascotPetUiOn) return;
    if (!need) {
      for (var i = 0; i < zuMascotPetUiListeners.length; i++) {
        var l = zuMascotPetUiListeners[i];
        try { if (l[0] && l[0].removeEventListener) l[0].removeEventListener(l[1], l[2], l[3]); } catch (e) { }
        try { if (l[0] && l[0].removeListener) l[0].removeListener(l[2]); } catch (e2) { }
      }
      zuMascotPetUiListeners = [];
      zuMascotPetUiOn = false;
      return;
    }
    if (typeof window === "undefined" || !window || typeof window.addEventListener !== "function") return;
    var onBlue = function () {
      zuMascotCancelAllDrags(true);
      // 失焦同样退出悬停与环视：blur 后不挥手、环视帧清零
      var nowB = Date.now();
      var walkB = function (rec) {
        if (!rec || !rec.actors) return;
        for (var i = 0; i < rec.actors.length; i++) {
          var ad = rec.actors[i] && rec.actors[i].adapter;
          if (!ad) continue;
          try { ad.hover(false, nowB); } catch (eB) { }
          try { if (ad.animator && typeof ad.animator.clearGaze === "function") ad.animator.clearGaze(nowB); } catch (eB2) { }
        }
      };
      if (zuMascotStages) zuMascotStages.forEach(walkB);
      walkB(zuMascotFreeRec);
      walkB(zuMascotPreviewRec);
      if (typeof zuPetLookSyncArm === "function") { try { zuPetLookSyncArm(); } catch (eB3) { } }
    };
    /* 全局规则（站长 2026-12-18 裁定）：所有动画忽略系统「减少动态效果」——不再监听该媒体查询。 */
    window.addEventListener("blur", onBlue, false);
    zuMascotPetUiListeners = [[window, "blur", onBlue, false]];
    zuMascotPetUiOn = true;
  }

  function zuMascotRemoveActor(rec, actor) {
    if (!rec || !actor || !rec.actors) return;
    var i = rec.actors.indexOf(actor);
    if (i >= 0) rec.actors.splice(i, 1);
    if (actor.cleanup) { try { actor.cleanup(); } catch (e) { } }
    try { if (actor.el && actor.el.parentNode && actor.el.parentNode.removeChild) actor.el.parentNode.removeChild(actor.el); } catch (e2) { }
    if (rec.cv === actor.cv) rec.cv = rec.actors[0] ? rec.actors[0].cv : null;
    zuMascotDiagActors();
    zuMascotPetUiSync();
  }

  function zuMascotSpriteFail(rec, actor) {
    // onError 移除该 actor 并经 H 的提示通道告知（缺分片时静默跳过，不留黑框）。
    var msg = typeof L === "function"
      ? L("宠物素材加载失败，该宠物已临时隐藏。", "Pet asset failed to load; this pet is hidden for now.")
      : "宠物素材加载失败，该宠物已临时隐藏。";
    zuMascotRemoveActor(rec, actor);
    if (typeof zuPetLibNotice === "function") { try { zuPetLibNotice(msg); } catch (e) { } }
  }

  function zuMascotAttachSprite(rec, actor) {
    // 素材链：zuPetClient.loadAsset(key, sha256, done) → Blob → zuPetCreateSpriteAdapter
    //（解码缓存 key=petKey:sha256 共享、引用计数；done 收 05-pet-client 的结果对象 {ok, blob} / {ok:false, error}）。
    if (!rec || !actor || !zuMascotIsSpriteEntry(actor.entry)) return;
    var pkg = actor.entry.pkg;
    var sha = pkg && pkg.atlas && pkg.atlas.sha256 ? pkg.atlas.sha256 : "";
    if (!sha || typeof zuPetClient === "undefined" || !zuPetClient || typeof zuPetClient.loadAsset !== "function") {
      zuMascotSpriteFail(rec, actor);
      return;
    }
    try {
      zuPetClient.loadAsset(actor.entry.key, sha, function (a, b) {
        if (actor.torndown || stale()) return;
        var blob = null, err = null;
        if (a && typeof a === "object" && typeof a.ok === "boolean") {
          // 05-pet-client 的回执形状：{ok:true, blob, cached} / {ok:false, error}
          blob = a.ok ? (a.blob || null) : null; err = a.ok ? null : (a.error || "io_error");
        } else if (b === undefined || b === null) { blob = a || null; err = blob ? null : "io_error"; }
        else if (typeof a === "string") { err = a || "io_error"; blob = b || null; }
        else { blob = a || null; err = b || null; }
        if (err || !blob) { zuMascotSpriteFail(rec, actor); return; }
        var cfg = zuMascotPetConfig() || { };
        var adapter = zuPetCreateSpriteAdapter({
          petKey: actor.entry.key, sha256: sha, asset: blob, version: actor.entry.format,
          scalePercent: cfg.scalePercent || 100, radius: cfg.radius, reducedMotion: zuMascotReducedMotion(),
          pixelated: true, el: actor.el,
          onError: function () { if (!actor.torndown && !stale()) zuMascotSpriteFail(rec, actor); }
        });
        actor.adapter = adapter;
        // 受信扩展动画位图挂载：按 petKey 惰性取 pet-lib-anim-list
        // → loadAsset 扩展图集 → adapter.attachExt；引用计数归 runtime，dispose 经 extHandle 释放
        if (typeof zuPetAnimExtRuntimeAttach === "function") {
          try { adapter.extHandle = zuPetAnimExtRuntimeAttach(adapter); } catch (eE) { }
        }
        if (cfg.lookEnabled !== false && actor.entry.format !== 1 && typeof zuPetLookSubscribe === "function") {
          adapter.setEl(actor.el);
          zuPetLookSubscribe(adapter);
        }
        // 在途挂载补同步当前姿态（success 不补庆祝：重挂不补，§9.3）；旧 adapter 已庆祝过的轮记入
        // 新 adapter 的账本，乱序重推的同 turn success 不再补播
        try {
          var ph0 = rec.sentSpritePhase || rec.taskPose || "";
          if (ph0 === "success") ph0 = "";
          adapter.setStatus(ph0, rec.sentTurnKey || null, Date.now());
          if (rec.sentSpritePhase === "success" && rec.sentTurnKey && adapter.animator &&
              typeof adapter.animator.turnRemember === "function") {
            adapter.animator.turnRemember(rec.sentTurnKey);
          }
        } catch (eP) { }
        actor.spriteDirty = true;
        zuMascotPetUiSync();
      });
    } catch (e) {
      zuMascotSpriteFail(rec, actor);
    }
  }

  function zuMascotSyncSpriteBox(rec, actor) {
    // 画布尺寸 = geo 宽高；脚底锚点对地面线：el 高度只到锚点，画布向下溢出 (g.h - feetY)
    //（溢出区为图集脚底以下透明格，el 命中盒不遮挡输入卡）。
    if (!actor || !actor.adapter) return;
    var g = actor.adapter.geo();
    var cv = actor.cv;
    if (cv.width !== g.w || cv.height !== g.h) {
      cv.width = g.w;
      cv.height = g.h;
      actor.spriteDirty = true;
    }
    var feet = g.feetAnchorY || g.h;
    if (actor.spriteFeet !== feet || actor.spriteW !== g.w) {
      actor.spriteFeet = feet;
      actor.spriteW = g.w;
      actor.boxH = feet;
      actor.el.style.width = g.w + "px";
      actor.el.style.height = feet + "px";
      actor.cv.style.width = g.w + "px";
      actor.cv.style.height = g.h + "px";
      actor.cv.style.bottom = (feet - g.h) + "px";
      actor.w = g.w;
      actor.spriteH = g.collisionH;
      actor.spriteDirty = true;
      if (rec && rec.isFree) zuMascotFreeApplyPos(rec, actor);
      if (typeof zuPetLookInvalidateRect === "function") zuPetLookInvalidateRect(actor.adapter);
    }
  }

  // v557 第三方宠物空闲自主巡逻：会话空闲时随机沿输入框舞台走动（图集 1/2 行），
  // 会话相位/拖拽/悬停/环视/reduced/polite 任一存在即让位；自由停放位与预览舞台不巡逻（自由位是用户摆放的、预览要静态看姿态）。
  function zuMascotSpritePatrol(rec, actor, now, reduced, polite) {
    var an = actor.adapter ? actor.adapter.animator : null;
    if (!an) return;
    var pd = actor.patrol;
    if (!pd) pd = actor.patrol = { nextAt: now + 2500 + ((actor.idx * 1373) % 5000), until: 0, dir: (actor.idx & 1) ? 1 : -1 };
    var canWalk = !rec.isFree && !rec.isPreview && !reduced && polite !== "hide" && !rec.liftHidden && !rec.menuYield &&
      !actor.dragging && !actor.stackedOn && !actor.flying && !zuMascotPhysManualAsleep(actor) &&
      an.base === "idle" && !an.gaze &&
      an.name !== "waving" && an.name !== "jumping" && an.name !== "review";
    if (!canWalk) {
      if (pd.until) {
        pd.until = 0;
        pd.nextAt = now + 6000;
        if (an.base === "idle" && (an.name === "running-right" || an.name === "running-left")) {
          try { an.enter("idle", now); } catch (eP0) { }
        }
      }
      return;
    }
    if (pd.until) {
      if (now >= pd.until) {
        pd.until = 0;
        pd.nextAt = now + 5000 + Math.floor(Math.random() * 7000);
        try { an.enter("idle", now); } catch (eP1) { }
        return;
      }
      var pw = Math.max(60, zuMascotStageW(rec) - 36);
      if (an.name === "idle") { try { an.enter(pd.dir > 0 ? "running-right" : "running-left", now); } catch (eP2) { } }
      actor.x += pd.dir * 0.8;
      if (actor.x < 0) {
        actor.x = 0; pd.dir = 1;
        try { an.enter("running-right", now); } catch (eP3) { }
      } else if (actor.x > pw - actor.w) {
        actor.x = pw - actor.w; pd.dir = -1;
        try { an.enter("running-left", now); } catch (eP4) { }
      }
      if (actor.el) actor.el.style.transform = "translate3d(" + Math.round(actor.x) + "px," + Math.round(actor.y || 0) + "px,0)";
      return;
    }
    if (now >= pd.nextAt) {
      pd.dir = Math.random() < 0.5 ? -1 : 1;
      pd.until = now + 1400 + Math.floor(Math.random() * 2600);
      try { an.enter(pd.dir > 0 ? "running-right" : "running-left", now); } catch (eP5) { }
    }
  }

  function zuMascotRenderSpriteActor(rec, actor, now, reduced, polite) {
    if (!actor.adapter) return;   // 素材在途：等待 loadAsset 回执，不绘制
    var hidden = polite === "hide" || !!rec.liftHidden;
    try { actor.adapter.setHidden(hidden, now); } catch (e) { }
    try { actor.adapter.setReduced(reduced, now); } catch (e2) { }
    /* Pet 3.0 行为接线（PC4）：手动睡眠视觉先于巡逻落帧；睡着不巡逻由 patrol 门控。
     * V1 zuPetBhv.pickAnimReq 一次性动画消费链已随 V1 行为分片删除（X14）；一次性动画唯一入口是
     * ZU_MASCOT_PC4_API.playAnim（V2 runtime/菜单）。 */
    if (!hidden) {
      try { zuMascotBhvSpriteSleep(rec, actor, now); } catch (eBh0) { }
    }
    zuMascotSyncSpriteBox(rec, actor);
    zuMascotSpritePatrol(rec, actor, now, reduced, polite);
    var st = actor.adapter.slot ? actor.adapter.slot.state : "";
    if (st !== actor.slotState) {
      actor.slotState = st;
      if (st === "ready") actor.spriteDirty = true;
    }
    var fr = null;
    try { fr = actor.adapter.frameAt(now); } catch (e3) { }
    var key = fr ? ((fr.ext ? "e:" : "b:") + fr.row + ":" + fr.col) : "";
    // 帧或位置变化才重绘（合同 §10.3）：position 变化由 transform 承担，这里只看帧与脏标记
    if (actor.spriteDirty || key !== actor.lastDrawKey) {
      actor.ctx.clearRect(0, 0, actor.cv.width, actor.cv.height);
      try { actor.adapter.draw(actor.ctx, 0, 0); } catch (e4) { }
      actor.lastDrawKey = key;
      actor.spriteDirty = false;
    }
    var rk = Math.round(actor.x) + "," + Math.round(actor.y);
    if (rk !== actor.lastRectKey) {
      actor.lastRectKey = rk;
      if (typeof zuPetLookInvalidateRect === "function") zuPetLookInvalidateRect(actor.adapter);
    }
  }

  // ---------- 自由停放：placement:"free" 时唯一窗口级舞台 ----------
  /* D+ F06：标题栏高度实测（宿主 env(titlebar-area-height) 的真实渲染高度：.titlebar /
   * .desktop-titlebar / [data-tauri-decorum-tb]），1s 节流缓存，窗口尺寸变化即失效重测；
   * 宿主默认 48 只作取不到时的兜底（asar 证据：platform-windows-desktop:top-[calc(env(titlebar-area-height,48px)+…)]，
   * 不写死 48 为所有平台永久值）。free 舞台安全边界与 Window Scope 投影共用同一口径。 */
  var zuMascotTbCache = { h: 48, at: 0 };
  function zuMascotTitlebarH(now) {
    if (zuMascotTbCache.at && now - zuMascotTbCache.at < ZU_MASCOT_GEO_RECHECK_MS) return zuMascotTbCache.h;
    var tb = 48;
    try {
      var tbEl = document.querySelector(".titlebar, .desktop-titlebar, [data-tauri-decorum-tb]");
      if (tbEl && typeof tbEl.getBoundingClientRect === "function") {
        var tr = tbEl.getBoundingClientRect();
        if (tr && tr.height > 0) tb = tr.height;
      }
    } catch (eTb) { }
    zuMascotTbCache.h = tb;
    zuMascotTbCache.at = now;
    return tb;
  }

  function zuMascotFreeTitleSafe() {
    return zuMascotTitlebarH(Date.now());
  }

  function zuMascotWinSize() {
    var w = 1024, h = 768;
    try {
      if (typeof window !== "undefined" && window) {
        if (isFinite(window.innerWidth) && window.innerWidth > 0) w = window.innerWidth;
        if (isFinite(window.innerHeight) && window.innerHeight > 0) h = window.innerHeight;
      }
    } catch (e) { }
    return { w: w, h: h };
  }

  function zuMascotFreeBounds(rec, actor) {
    // 安全边界：窗口内、标题栏 48px 之下；菜单与互动卡走 CheckPolite 的舞台级避让。
    // 宿主矩形按舞台缓存（v587 调度预算）：geo.dirty 或 ≥1s 兜底才重读，拖拽 onMove 不再每次强制布局。
    var sz = zuMascotWinSize();
    var topSafe = zuMascotFreeTitleSafe();
    var g = zuMascotGeoAttach(rec);
    var now = Date.now();
    var hr = (g && !g.dirty && g.hrAt && now - g.hrAt < ZU_MASCOT_GEO_RECHECK_MS) ? g.hr : null;
    if (hr === null) {
      try { hr = rec && rec.host && rec.host.getBoundingClientRect ? rec.host.getBoundingClientRect() : null; } catch (e) { hr = null; }
      if (g) { g.hr = hr; g.hrAt = now; g.dirty = false; }
    }
    return {
      x0: 0, y0: topSafe,
      x1: Math.max(0, sz.w - (actor.w || 72)),
      y1: Math.max(topSafe, sz.h - (actor.boxH || 56)),
      hr: hr
    };
  }

  // 输入矩形避让：目标点与活动输入卡相交时优先上移到卡顶之上，
  // 放不下再贴卡底；纯函数，拖拽 onMove 与初始布局/缩放重钳位（FreeApplyPos）共用同一口径。
  function zuMascotFreeAvoidInput(b, x, y, w, boxH) {
    if (!b || !b.hr || !(b.hr.width > 0)) return y;
    if (y + boxH > b.hr.top && y < b.hr.bottom && x + w > b.hr.left && x < b.hr.right) {
      if (b.hr.top - boxH >= b.y0) y = b.hr.top - boxH;
      else y = Math.min(b.y1, b.hr.bottom);
    }
    return y;
  }

  function zuMascotFreeApplyPos(rec, actor) {
    var sz = zuMascotWinSize();
    var topSafe = zuMascotFreeTitleSafe();
    var maxX = Math.max(0, sz.w - (actor.w || 72));
    var maxY = Math.max(topSafe, sz.h - (actor.boxH || 56));
    var x = Math.round(Math.max(0, Math.min(1, actor.fx == null ? 0 : actor.fx)) * maxX);
    var y = Math.round(topSafe + Math.max(0, Math.min(1, actor.fy == null ? 0.85 : actor.fy)) * Math.max(1, maxY - topSafe));
    // 初始布局/缩放重钳位与拖拽同一避让口径：不遮活动输入卡、不进标题栏拖拽区
    var fb = zuMascotFreeBounds(rec, actor);
    y = zuMascotFreeAvoidInput(fb, x, y, actor.w || 72, actor.boxH || 56);
    x = Math.max(fb.x0, Math.min(fb.x1, x));
    actor.x = x;
    actor.y = y;
    if (actor.el) actor.el.style.transform = "translate3d(" + x + "px," + y + "px,0)";
  }

  function zuMascotFreePlace(rec, actor, idx, total) {
    // 归一化 {fx,fy}∈[0,1]；sprite 键读 freePositions（主进程配置），原生键会话内默认铺开（键集只收库键）。
    var cfg = zuMascotPetConfig();
    var saved = cfg && cfg.freePositions && actor.entry && cfg.freePositions[actor.entry.key];
    var nx, ny;
    if (saved && isFinite(saved.nx) && isFinite(saved.ny)) {
      nx = saved.nx;
      ny = saved.ny;
    } else {
      nx = (idx + 0.5) / Math.max(1, total);
      ny = 0.85;
    }
    actor.fx = Math.min(1, Math.max(0, nx));
    actor.fy = Math.min(1, Math.max(0, ny));
    actor.placement = "free";
    actor.el.style.top = "0";
    actor.el.style.bottom = "auto";
    zuMascotFreeApplyPos(rec, actor);
  }

  function zuMascotFreePosKeyCount() {
    var cfg = zuMascotPetConfig();
    var fp = cfg && cfg.freePositions;
    if (!fp || typeof fp !== "object") return 0;
    var n = 0;
    for (var k in fp) if (Object.prototype.hasOwnProperty.call(fp, k)) n++;
    return n;
  }

  // 自由停放重置位置：调用后下一拍把自由停放舞台全部 actor（含原生与第三方）
  // 铺回默认位置（第三方按当前配置里的 freePositions 取不到就用默认槽位）。
  function zuMascotFreeReset() {
    if (stale() || zuMascotPlacement() !== "free" || !zuMascotIsEnabled()) return;
    zuMascotFreeResetPending = true;
    zuMascotArm();
  }

  function zuMascotFreeSave(rec, actor) {
    // 拖拽结束至多一次 setConfig（整表替换 freePositions，本地合并后 CAS）。
    if (!actor.entry || !zuMascotIsSpriteEntry(actor.entry)) return;
    if (typeof zuPetClient === "undefined" || !zuPetClient || typeof zuPetClient.setConfig !== "function") return;
    var cfg = zuMascotPetConfig();
    var merged = { };
    var old = cfg && cfg.freePositions;
    if (old) for (var k in old) if (Object.prototype.hasOwnProperty.call(old, k)) merged[k] = old[k];
    merged[actor.entry.key] = { nx: actor.fx, ny: actor.fy };
    try { zuPetClient.setConfig({ freePositions: merged }, function () { }); } catch (e) { }
    zuMascotFreePosCount = zuMascotFreePosKeyCount();
  }

  function zuMascotFreePopulate(rec) {
    for (var i = 0; i < rec.actors.length; i++) {
      if (rec.actors[i].cleanup) rec.actors[i].cleanup();
      try { if (rec.actors[i].el && rec.actors[i].el.remove) rec.actors[i].el.remove(); } catch (e) { }
    }
    rec.actors = [];
    rec.modeKey = zuMascotMode();
    rec.stageKey = zuMascotStageKey();
    var list = zuMascotActiveList();
    for (var j = 0; j < list.length; j++) {
      var na = zuMascotCreateActor(rec, rec.stage, list[j], j, list.length);
      rec.actors.push(na);
      if (na.entry) zuMascotAttachSprite(rec, na);
      zuMascotFreePlace(rec, na, j, list.length);
      na.walkSteps = 0;   // 自由停放不巡逻（地面/地面写回语义只属于 composer 舞台）
    }
    rec.cv = rec.actors[0] ? rec.actors[0].cv : null;
    zuMascotFreePosCount = zuMascotFreePosKeyCount();
    zuMascotDiagActors();
    zuMascotPetUiSync();
  }

  function zuMascotFreeEnsure() {
    if (zuMascotPlacement() !== "free" || !zuMascotIsEnabled() || typeof document === "undefined" ||
        (typeof mobileMode !== "undefined" && mobileMode)) {
      zuMascotFreeRemove();
      return null;
    }
    if (zuMascotFreeRec && zuMascotFreeRec.stage && zuMascotFreeRec.stage.isConnected !== false) {
      var hostChanged = !!(zuMascotFreeHost && zuMascotFreeRec.host !== zuMascotFreeHost);
      if (hostChanged) zuMascotFreeRec.host = zuMascotFreeHost;
      if (zuMascotFreeRec.stageKey !== zuMascotStageKey()) {
        zuMascotFreePopulate(zuMascotFreeRec);
      } else if (hostChanged) {
        for (var hi = 0; hi < zuMascotFreeRec.actors.length; hi++) {
          // 塔身演员不重钳（v670）：位置由支撑对账，重钳会把骑者拽回旧停放位
          if (!zuMascotFreeRec.actors[hi].dragging && !zuMascotFreeRec.actors[hi].stackedOn) {
            zuMascotFreeApplyPos(zuMascotFreeRec, zuMascotFreeRec.actors[hi]);
          }
        }
      }
      return zuMascotFreeRec;
    }
    zuMascotFreeRemove();
    zuMascotEnsureStyle();
    var stage = document.createElement("div");
    stage.className = ZU_MASCOT_STAGE_CLS + " zu-mascot-free";
    stage.setAttribute("data-zusage-mascot-gen", String(MY_GEN));
    stage.setAttribute("data-zusage-free", "1");
    stage.setAttribute("aria-hidden", "true");
    (document.body || document.documentElement).appendChild(stage);
    var rec = {
      host: zuMascotFreeHost, stage: stage, actors: [], cv: null, modeKey: "", stageKey: "",
      taskPose: "", taskPoseSince: 0, sentTurnKey: null, sentSpritePhase: null,
      bySid: { }, bySidOrder: [], anchorSid: null, isFree: true, liftHidden: false
    };
    zuMascotFreeRec = rec;
    zuMascotFreePopulate(rec);
    return rec;
  }

  function zuMascotFreeRemove() {
    var rec = zuMascotFreeRec;
    zuMascotFreeRec = null;
    zuMascotFreeResetPending = false;
    if (rec && zuMascotEnvFxHost === rec.stage) zuMascotEnvFxDispose();   // X09+D+REPRO-01：仅归还确实属于该自由舞台的资源；rec=null（无自由舞台）不释放 Composer 环境层
    if (!rec) { zuMascotPetUiSync(); return; }
    for (var i = 0; i < rec.actors.length; i++) {
      if (rec.actors[i].dragging) zuMascotEndDrag(rec, rec.actors[i], { cancel: true });
      if (rec.actors[i].cleanup) rec.actors[i].cleanup();
    }
    zuMascotRecGeoDispose(rec);   // 几何 observer 随自由舞台摘除归还（v587 调度预算）
    try { if (rec.stage && rec.stage.parentNode) rec.stage.parentNode.removeChild(rec.stage); } catch (e) { }
    zuMascotDiagActors();
    zuMascotPetUiSync();
  }

  function zuMascotFreeTick() {
    // 预览与移动远控不挂（Ensure 内门控）；窗口缩放/DPI 变化按归一化位置重新钳位。
    if (zuMascotPlacement() !== "free" || !zuMascotIsEnabled()) {
      zuMascotFreeRemove();
      return;
    }
    var rec = zuMascotFreeEnsure();
    if (!rec) return;
    rec.host = zuMascotFreeHost;
    if (zuMascotFreeResetPending) {
      zuMascotFreeResetPending = false;
      var total = rec.actors.length;
      for (var ri = 0; ri < total; ri++) {
        var ra = rec.actors[ri];
        if (!ra || ra.dragging) continue;
        ra.userPlaced = false;
        ra.stackedOn = null;   // 重置铺开即拆塔（v670）：全部演员回默认槽位
        zuMascotFreePlace(rec, ra, ri, total);
        if (ra.adapter && typeof zuPetLookInvalidateRect === "function") zuPetLookInvalidateRect(ra.adapter);
      }
    }
    var sz = zuMascotWinSize();
    var resized = sz.w !== zuMascotWinW || sz.h !== zuMascotWinH;
    zuMascotWinW = sz.w;
    zuMascotWinH = sz.h;
    if (resized) {
      for (var i = 0; i < rec.actors.length; i++) {
        if (rec.actors[i].dragging) continue;
        if (rec.actors[i].flying) continue;   // 飞行体位置由物理步按最新 WinSize 钳制，FreeApplyPos 会双写/闪跳（D §1）
        if (rec.actors[i].stackedOn) continue;   // 塔身演员由支撑对账（v670），不按停放位重钳
        if (rec.actors[i].adapter) zuMascotSyncSpriteBox(rec, rec.actors[i]);
        zuMascotFreeApplyPos(rec, rec.actors[i]);
      }
    }
    zuMascotRenderStage(rec);
  }

  // ---------- 配置订阅（性能预算 §11：能力旗标缺失时零订阅零请求） ----------
  function zuMascotPetWatchStart() {
    if (zuMascotPetWatchOn) return;
    if (typeof mobileMode !== "undefined" && mobileMode) return;
    if (typeof window === "undefined" || !window || !window.__zusagePluginState || window.__zusagePluginState.petLibrary !== true) return;
    if (typeof zuPetClient === "undefined" || !zuPetClient || typeof zuPetClient.subscribe !== "function") return;
    zuMascotPetWatchOn = true;
    zuMascotFreePosCount = zuMascotFreePosKeyCount();
    try {
      var g = typeof zuPetClient.get === "function" ? zuPetClient.get() : null;
      if ((!g || !g.probed) && typeof zuPetClient.probe === "function") zuPetClient.probe();   // 幂等；未 probed 才发
    } catch (e) { }
    try {
      zuMascotPetUnsub = zuPetClient.subscribe(function (msg) { zuMascotPetApply(msg); });
    } catch (e2) {
      zuMascotPetWatchOn = false;
    }
  }

  function zuMascotPetApply(msg) {
    // ready/config/view：重算 master（00 的启动初值只看原生阵容，配置到达后由此重算）+ 按需重建 actor。
    if (stale()) return;
    /* D+ F11：配置推送接缝——pc4 帧同步捕获天气配置代际（主进程每次 patch 成功都推
     * kind:"pc4-evt" 的 config.changed 帧，客户端原样透传给订阅者），拍间 A→B→A 不漏。 */
    if (msg && (msg.kind === "pc4-evt" || msg.kind === "pc4-config")) {
      if (msg.kind === "pc4-evt") zuMascotEnvWxSeam(msg.event);
      return;
    }
    var before = zuMascotIsEnabled();
    if (typeof state === "object" && state) {
      var m = zuMascotMasterOf() ? 1 : 0;
      if (state.mascotEnabled !== m) {
        state.mascotEnabled = m;
        if (typeof persist === "function") { try { persist(); } catch (e) { } }
      }
    }
    var after = zuMascotIsEnabled();
    var prevFpCount = zuMascotFreePosCount;
    var nextFpCount = zuMascotFreePosKeyCount();
    zuMascotFreePosCount = nextFpCount;
    var fpReset = prevFpCount > 0 && nextFpCount === 0;
    if (fpReset) zuMascotFreeReset();
    var key = zuMascotStageKey();
    var dirty = false;
    if (zuMascotStages) zuMascotStages.forEach(function (rec) { if (rec.stageKey !== key) dirty = true; });
    if (zuMascotFreeRec && zuMascotFreeRec.stageKey !== key) dirty = true;
    if (before !== after || dirty || fpReset || (msg && (msg.kind === "config" || msg.kind === "view"))) {
      zuMascotSyncEnabled();
      if (zuMascotIsEnabled()) { try { zuMascotFreeTick(); } catch (e2) { } }
    }
    zuMascotDiagActors();
  }

  function zuMascotCreateActor(rec, stage, kind, idx, total) {
    var isSprite = zuMascotIsSpriteEntry(kind);
    var entry = isSprite ? kind : null;
    var kindId = isSprite ? String(kind.key) : kind;
    var isMini = !isSprite && zuMascotIsMiniKind(kindId);
    var actorW = isMini ? 40 : 72;
    var el = document.createElement("div");
    el.className = "zu-mascot-actor" + (isMini ? " is-mini" : "");
    el.setAttribute("data-species", kindId);
    if (isSprite) {
      // 第三方宠物的 displayName 是不可信文本；setAttribute 的值上下文天然安全（不进 HTML 解析）。
      var disp = entry.pkg && entry.pkg.displayName ? String(entry.pkg.displayName) : kindId;
      el.setAttribute("title", disp);
    } else {
      el.setAttribute("title", zuMascotDisplayName(kindId));
    }
    var cv = document.createElement("canvas");
    cv.className = "zu-mascot-canvas";
    cv.width = actorW;
    cv.height = isMini ? 36 : 56;
    if (isSprite) { cv.width = 72; cv.height = 78; }   // 首帧占位；解码后由 SyncSpriteBox 按 geo 精确设尺寸
    el.appendChild(cv);
    var sw = Math.max(180, (stage.clientWidth || 420) - 36);
    var rightAnchor = Math.max(actorW, sw - actorW);
    var mainGap = Math.min(58, Math.max(30, Math.floor((sw - 40) / 4)));
    var mainOrder = { glm: 4, cat: 0, clawd: 1, dragon: 2, whale: 3 };
    var initX = isMini
      ? Math.min(rightAnchor, 12 + (idx % 3) * Math.min(60, Math.max(26, Math.floor(sw / 6))))
      : Math.max(0, rightAnchor - (mainOrder[kindId] !== undefined ? mainOrder[kindId] : idx) * mainGap);
    var actor = {
      stage: stage, el: el, kind: kindId, idx: idx, w: actorW, entry: entry,
      cv: cv, ctx: cv.getContext ? cv.getContext("2d") : null,
      x: initX, homeX: initX, y: 0, vx: 0, vy: 0, rot: 0, flying: false, leapTicks: 0,
      dir: isMini ? (idx % 2 === 0 ? "right" : "left") : "left",
      walkSteps: isMini ? (24 + idx * 7) : (idx === 0 ? 18 : 0),
      speed: isMini ? ([1.05, 0.86, 1.18][idx % 3] || 1.0) : 1.8,
      stackedOn: null, chromaUntil: 0, glmCodeUntil: 0, writeUntil: 0, bumpUntil: 0, slashUntil: 0, slashPose: "",
      angryUntil: 0, pokeStreak: 0, lastPokeAt: 0,
      happyUntil: 0, squashUntil: 0, pokeUntil: 0, pokePose: "", tickleUntil: 0, wakeUntil: 0,
      extraUntil: 0, extraPose: "", theaterUntil: 0, theaterPose: "",
      nextExtraAt: Date.now() + (isMini ? 2000 : 2600 + idx * 1800),
      asleep: false, lastActiveAt: Date.now(), dragging: false, dragMoved: false, dragWinBound: false,
      dragStartX: 0, dragStartY: 0, dragBaseX: 0, dragBaseY: 0, moveSamples: [], sym: "", clicks: [],
      // sprite 接线字段：adapter 就绪前不绘制
      adapter: null, slotState: "", spriteDirty: true, lastDrawKey: "", lastRectKey: "",
      spriteFeet: 0, spriteW: 0, spriteH: 0, boxH: isMini ? 36 : 56,
      captureId: null, dragLastCX: null, dragLastCY: null, fx: null, fy: null,
      physId: ++zuMascotPhysSeq,
      springMode: false, springTX: 0, springTY: 0, svx: 0, svy: 0,
      slingCandidate: false, slingPull: false, slingAnchor: null, slingUi: null, lastDown: null,
      physBusyUntil: 0, squashAt: 0, squashAmp: 0, squashDur: 0, impactSpeed: 0,
      flightStart: 0, flightSave: false, flightQuietMs: 0,
      placement: null, torndown: false
    };
    el.style.transform = "translate3d(" + actor.x + "px,0,0)";

    var onDown = function (ev) {
      if (ev.button !== undefined && ev.button !== 0) return;
      ev.preventDefault();
      // 手动睡眠：单击/拖拽只唤醒，不计数不拖拽不弹弓（smart-pet-physics.md（git 历史） §4；PC4 X06：
      // 唤醒意图经 requestSleepIntent 上报，drag 来源标注「显式唤醒」；V2 表无记录时回落 V1 setSleep 链）
      if (zuMascotPhysManualAsleep(actor)) {
        var pkSleep = zuMascotActorPetKey(actor);
        if (pkSleep) ZU_MASCOT_PC4_API.requestSleepIntent(pkSleep, "manual", false, "drag");
        actor.wakeUntil = Date.now() + 960;
        return;
      }
      var move = actor.thinkingMove;
      actor.dragging = true;
      dragWinOn();   // 进入拖拽才挂 window 指针对（捕获失败时拖拽仍靠它跟手）
      actor.flying = false;
      actor.floorJump = null;
      actor.dragMoved = false;
      actor.dragStartX = ev.clientX || 0;
      actor.dragStartY = ev.clientY || 0;
      actor.dragBaseX = actor.x + (move ? move.x : 0);
      actor.dragBaseY = actor.y + (move ? move.y : 0);
      actor.grabbedThinkingMove = !!move;
      var pnowD = zuMascotPhysNow();
      // 弹弓候选：第二次按下 280ms 内、同 actor、距上次按下 ≤12px（§6；同 actor 由每 actor 字段保证）
      var zcfgD = zuMascotPhysCfg();
      actor.slingCandidate = !!(actor.lastDown && zuMascotPhysOn(rec) && zcfgD.slingshot !== false &&
        zcfgD.enabled !== false &&   // v732：弹弓同甩抛，属主动手势，不再吃 reduced 门
        zuPetPhysSlingCandidate(actor.lastDown, { t: pnowD, x: actor.dragStartX, y: actor.dragStartY }));
      actor.slingAnchor = actor.slingCandidate
        ? { x: actor.x + actor.w / 2, y: actor.y + (actor.boxH || 56) / 2 }
        : null;
      actor.slingPull = false;
      actor.lastDown = { t: pnowD, x: actor.dragStartX, y: actor.dragStartY };
      // 弹簧拖拽（默认开）：仅 composer + rAF + enabled + 非 reduced；free/预览/无 rAF/减少动态保持旧直跟
      actor.springMode = !!(zuMascotPhysOn(rec) && zcfgD.enabled !== false && !zuMascotReducedMotion() &&
        !rec.isFree && typeof requestAnimationFrame === "function");
      if (actor.springMode) {
        actor.vx = 0; actor.vy = 0;
        actor.svx = 0; actor.svy = 0;
        actor.springTX = actor.x;
        actor.springTY = actor.y;
        zuMascotArmPhys();
      }
      actor.moveSamples = [{ t: pnowD, x: actor.dragBaseX, y: actor.dragBaseY }];
      // 增量基准从本手按下位置起算：上次拖拽的落点不得参与本次方向磁滞（首步丢增量/1px 误触发反向）
      actor.dragLastCX = actor.dragStartX;
      actor.dragLastCY = actor.dragStartY;
      zuMascotCollapseTowerOnDetach(rec.actors, actor, rec);
      actor.lastActiveAt = Date.now();
      el.style.transition = "none";
      if (move) {
        zuMascotStopThinkingMove(actor);
        el.style.transform = "translate3d(" + actor.dragBaseX + "px," + actor.dragBaseY + "px,0)";
      }
      if (actor.adapter) {
        try { actor.adapter.hover(false, Date.now()); } catch (eH) { }   // 点击/拖拽前清 hover dwell
        try { actor.adapter.dragStart(Date.now()); } catch (eDs) { }
      }
      if (el.setPointerCapture && ev.pointerId != null) {
        try { el.setPointerCapture(ev.pointerId); actor.captureId = ev.pointerId; } catch (eC) { }
      }
      el.style.zIndex = "30";
    };
    var onMove = function (ev) {
      if (!actor.dragging) return;
      var dx = (ev.clientX || 0) - actor.dragStartX;
      var dy = (ev.clientY || 0) - actor.dragStartY;
      if (Math.abs(dx) > 5 || Math.abs(dy) > 5) actor.dragMoved = true;   // 拖拽阈值统一 5 CSS px（裁决 §13）
      if (actor.grabbedThinkingMove && !actor.dragMoved) return;
      var nowM = Date.now();
      var pnowM = zuMascotPhysNow();
      // 弹弓转正：候选 + 越过拖拽阈值 → 清本次连击串（不触发 tickle/angry），拉线开始（§6）
      if (actor.slingCandidate && actor.dragMoved && !actor.slingPull) {
        if (zuMascotPhysOn(rec) && zuMascotPhysCfg().enabled !== false) {   // v732：弹弓不吃 reduced 门
          actor.slingPull = true;
          actor.springMode = false;   // sling 直跟指针，弹簧让位
          actor.clicks = [];
          actor.pokeStreak = 0;
          zuMascotSlingUiEnsure(actor, stage);
        } else {
          actor.slingCandidate = false;
          actor.slingAnchor = null;
        }
      }
      var nx, ny;
      if (rec.isFree) {
        // 自由停放：只在窗口安全边界内移动，并避开活动输入矩形
        var fb = zuMascotFreeBounds(rec, actor);
        var fx2 = Math.max(fb.x0, Math.min(fb.x1, actor.dragBaseX + dx));
        var fy2 = Math.max(fb.y0, Math.min(fb.y1, actor.dragBaseY + dy));
        fy2 = zuMascotFreeAvoidInput(fb, fx2, fy2, actor.w, actor.boxH || 56);
        nx = fx2;
        ny = fy2;
        var bw = Math.max(1, fb.x1 - fb.x0), bh = Math.max(1, fb.y1 - fb.y0);
        actor.fx = (fx2 - fb.x0) / bw;
        actor.fy = (fy2 - fb.y0) / bh;
      } else {
        var maxX = Math.max(40, (stage.clientWidth || 240) - actor.w);
        var sr = stage.getBoundingClientRect ? stage.getBoundingClientRect() : null;
        var minY = sr && sr.bottom > 64 ? -(sr.bottom - 56) : -600;
        nx = Math.max(0, Math.min(maxX, actor.dragBaseX + dx));
        var floor = zuMascotGroundY(rec, actor);
        var dragBelowFloor = rec.lift && floor === 0 ? 3 : 8;
        ny = Math.max(minY, Math.min(floor + dragBelowFloor, actor.dragBaseY + dy));
      }
      if (actor.springMode) {
        // 弹簧拖拽：指针事件只定目标，rAF 单点写位置（§1）
        actor.springTX = nx;
        actor.springTY = ny;
      } else {
        actor.x = nx;
        actor.y = ny;
      }
      zuPetPhysTrailPush(actor.moveSamples, { t: pnowM, x: nx, y: ny }, pnowM);
      if (actor.adapter) {
        // 12px 方向磁滞在 animator 内部按事件增量累积
        var ndx = (ev.clientX || 0) - (actor.dragLastCX == null ? (ev.clientX || 0) : actor.dragLastCX);
        var ndy = (ev.clientY || 0) - (actor.dragLastCY == null ? (ev.clientY || 0) : actor.dragLastCY);
        actor.dragLastCX = ev.clientX || 0;
        actor.dragLastCY = ev.clientY || 0;
        try { actor.adapter.dragMove(ndx, ndy, nowM); } catch (eF) { }
      }
      if (actor.slingPull) zuMascotSlingUiUpdate(rec, actor, stage, zuPetPhysPreset(zuMascotPhysCfg().preset));
      if (!actor.springMode) el.style.transform = "translate3d(" + nx + "px," + ny + "px,0)";
    };
    var onUp = function (ev) {
      if (!actor.dragging) return;
      zuMascotEndDrag(rec, actor, { ev: ev });
    };
    var onDragCancel = function () { zuMascotEndDrag(rec, actor, { cancel: true }); };
    var onHoverEnter = function () { zuMascotActorHover(actor, true); };
    var onHoverLeave = function () { zuMascotActorHover(actor, false); };
    /* Pet 3.0 右键菜单（C-integration §5）：正式舞台换 zuPetMenu，
     * 预览舞台保持只吞事件。打开即让位（menuYield + CancelAllDrags + bhv.menuOpen），关闭还原由
     * handle.close 包装与 zuMascotMenuYieldSync 每拍对账双保险（B 的内部关闭不经 handle）。 */
    var zuPetMenuOpenThis = function (openerEl) {
      if (rec.isPreview) return;
      if (typeof zuPetMenu === "undefined" || !zuPetMenu || typeof zuPetMenu.open !== "function") {
        if (typeof instances !== "undefined") {
          for (var nf = 0; nf < instances.length; nf++) {
            if (instances[nf].openMascotSettings && instances[nf].openMascotSettings(rec.host)) return;
          }
        }
        return;
      }
      var bhvPk = typeof zuMascotActorPetKey === "function" ? zuMascotActorPetKey(actor) : "";
      var bhvAsleep = zuMascotPhysManualAsleep(actor);
      var bhvLangEn = typeof state === "object" && state && state.lang === "en";
      var bhvSleepTxt = bhvLangEn ? "I'm sleeping" : "我在睡觉";
      var bhvDis = function () { return { disabled: true, reason: bhvSleepTxt }; };
      var bhvTitle = (isSprite && entry && entry.pkg && entry.pkg.displayName) ? String(entry.pkg.displayName) : zuMascotDisplayName(actor.kind);
      var bhvMini = !isSprite && zuMascotIsMiniKind(actor.kind);
      var bhvAnimChildren = null;
      if (!bhvAsleep && typeof zuPetAnim !== "undefined" && zuPetAnim && zuPetAnim.categories) {
        bhvAnimChildren = [];
        var bhvCaps = null;
        if (typeof zuPetAnim.capsFor === "function") { try { bhvCaps = zuPetAnim.capsFor(bhvPk, zuMascotBhvExtInfoOf(actor)); } catch (eCf) { } }
        var bhvCatKeys = ["dailyLife", "work", "balance", "interact", "sleep", "exclusive"];
        for (var ci = 0; ci < bhvCatKeys.length; ci++) {
          var bhvCat = zuPetAnim.categories[bhvCatKeys[ci]];
          if (!bhvCat || !bhvCat.length) continue;
          if (bhvAnimChildren.length) bhvAnimChildren.push({ sep: true });
          for (var ai = 0; ai < bhvCat.length; ai++) {
            var bhvAid = bhvCat[ai];
            var bhvSup = bhvCaps && bhvCaps.support ? bhvCaps.support[bhvAid] : "";
            var bhvBad = bhvSup === "static";
            bhvAnimChildren.push({
              id: "anim:" + bhvAid, label: zuPetAnim.name(bhvAid, bhvLangEn),   // 动作显示名，不再显示内部 id
              disabled: bhvBad,
              reason: bhvBad ? (bhvLangEn ? "Unavailable for this pet" : "该伙伴当前素材不可用") : ""
            });
          }
        }
        if (!bhvAnimChildren.length) bhvAnimChildren = null;
      }
      var bhvAnchor = null;
      try { if (el.getBoundingClientRect) bhvAnchor = el.getBoundingClientRect(); } catch (eRc) { }
      if (!bhvAnchor) bhvAnchor = { left: 0, top: 0, width: 0, height: 0 };
      var bhvNeutral = function () {
        zuMascotPc4FactSay(bhvPk, bhvLangEn ? "This needs a newer host build to use." : "该能力需更新主进程后可用。", 6000);
      };
      /* PC4 运行态（D5 菜单：暂停/恢复陪伴）：engineSnapshot().paused；缺席（runtime 未启动）按未暂停。 */
      var bhvPc4Paused = false;
      try {
        if (typeof ZU_PC4_RUNTIME !== "undefined" && ZU_PC4_RUNTIME && typeof ZU_PC4_RUNTIME.engineSnapshot === "function") {
          bhvPc4Paused = ZU_PC4_RUNTIME.engineSnapshot().paused === true;   // runtime 包装字段（引擎 snapshot.paused）
        }
      } catch (ePz) { }
      var bhvItems = [
        { id: "chat", label: bhvLangEn ? "Chat with me (T)" : "和我聊天(T)", disabled: bhvAsleep, reason: bhvAsleep ? bhvSleepTxt : "" },
        { id: "say", label: bhvLangEn ? "Say hi" : "说句话", disabled: bhvAsleep, reason: bhvAsleep ? bhvSleepTxt : "" },
        { id: "quota", label: bhvLangEn ? "Quota details" : "查看额度", disabled: bhvAsleep, reason: bhvAsleep ? bhvSleepTxt : "" },
        { id: "weather", label: bhvLangEn ? "Weather" : "查询天气", disabled: bhvAsleep, reason: bhvAsleep ? bhvSleepTxt : "" },
        {
          id: "anim", label: bhvLangEn ? "Play animation ▸" : "播放动画 ▸",
          disabled: bhvAsleep || !bhvAnimChildren, reason: bhvAsleep ? bhvSleepTxt : (bhvAnimChildren ? "" : (bhvLangEn ? "No playable animations" : "暂无可播放的动画")),
          children: bhvAnimChildren || undefined
        },
        { id: "sleep", label: bhvAsleep ? (bhvLangEn ? "Wake up (S)" : "起来(S)") : (bhvLangEn ? "Sleep (S)" : "睡觉(S)") },
        { id: "pause", label: bhvPc4Paused ? (bhvLangEn ? "Resume companion" : "恢复陪伴") : (bhvLangEn ? "Pause companion" : "暂停陪伴") },
        { id: "home", label: bhvLangEn ? "Back to spot" : "回到原位" },
        { id: "reload", label: bhvLangEn ? "Reload config" : "重载配置", disabled: bhvAsleep, reason: bhvAsleep ? bhvSleepTxt : "" },
        { id: "settings", label: bhvLangEn ? "Pet settings" : "宠物设置" },
        { id: "primary", label: bhvLangEn ? "Set as primary" : "设为主伙伴", disabled: bhvAsleep, reason: bhvAsleep ? bhvSleepTxt : "" },
        {
          id: "exit", label: bhvLangEn ? "Send off" : "下场",
          disabled: bhvMini || (isSprite && typeof petLibToggleKey !== "function"),
          reason: bhvMini ? (bhvLangEn ? "The three mini crabs join and leave together" : "迷你小蟹角三只同进退")
            : (isSprite && typeof petLibToggleKey !== "function") ? (bhvLangEn ? "Needs a newer host build" : "该能力需更新主进程后可用") : ""
        }
      ];
      // 先收旧菜单再让位：旧实例的 onClose 还原它自己的 rec；若留给 open() 内部做单例替换，这次还原会晚于
      // 新实例的让位——同舞台两只伙伴时正好把新让位冲掉（菜单开着却恢复巡逻、行为侧以为菜单已关）
      if (typeof zuPetMenu !== "undefined" && zuPetMenu && typeof zuPetMenu.isOpen === "function" && typeof zuPetMenu.close === "function") {
        try { if (zuPetMenu.isOpen()) zuPetMenu.close(false); } catch (eMc0) { }
      }
      rec.menuYield = true;   // D §2：巡逻/碰撞静止障碍让位门
      if (typeof zuMascotCancelAllDrags === "function") { try { zuMascotCancelAllDrags(true); } catch (eCd) { } }
      zuMascotMenuActor = actor;
      zuMascotMenuRec = rec;
      var bhvMenu = null;
      try {
        bhvMenu = zuPetMenu.open({
          anchorRect: bhvAnchor,
          title: bhvTitle,
          subtitle: bhvAsleep ? (bhvLangEn ? "Sleeping" : "睡觉中") : bhvPk,
          items: bhvItems,
          opener: openerEl || null,
          onClose: function () { zuMascotMenuYieldRestore(rec, actor); },   // Esc/外点/resize/选中/单例替换都即时还原
          onSelect: function (id) {
            try {
              if (id === "chat") {
                if (typeof zuPetChat !== "undefined" && zuPetChat && typeof zuPetChat.open === "function") {
                  zuPetChat.open(bhvPk, bhvAnchor);
                } else bhvNeutral();
              } else if (id === "say") {
                /* 说句话（D2 manual 显式动作，不受普通冷却）：唯一语料 manual 类选句 + 事实气泡。 */
                var pc4Say = null;
                try {
                  if (typeof ZU_PC4_DIALOGUE !== "undefined" && ZU_PC4_DIALOGUE && typeof ZU_PC4_DIALOGUE.pick === "function" &&
                      typeof ZU_PC4_CORPUS !== "undefined" && ZU_PC4_CORPUS && ZU_PC4_CORPUS.entries) {
                    var pc4Persona = "default";
                    var pc4ViewSay = typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.pc4View === "function" ? zuPetClient.pc4View() : null;
                    var pc4PetSay = pc4ViewSay && pc4ViewSay.pets ? pc4ViewSay.pets[bhvPk] : null;
                    if (pc4PetSay && typeof pc4PetSay.personaPreset === "string") pc4Persona = pc4PetSay.personaPreset;
                    var pc4Pick = ZU_PC4_DIALOGUE.pick(ZU_PC4_CORPUS.entries, { category: "manual", persona: pc4Persona, lang: bhvLangEn ? "en" : "zh" }, { rng: Math.random });
                    pc4Say = pc4Pick && pc4Pick.entry ? (bhvLangEn ? pc4Pick.entry.en : pc4Pick.entry.zh) : null;
                  }
                } catch (eSay) { }
                if (pc4Say) zuMascotPc4FactSay(bhvPk, pc4Say, 6000);
                else bhvNeutral();
              } else if (id === "pause") {
                /* 暂停/恢复陪伴（D5）：pause 是临时运行态（重启清空），经 runtime 喂引擎 pause 事件。 */
                try {
                  if (typeof ZU_PC4_RUNTIME !== "undefined" && ZU_PC4_RUNTIME && typeof ZU_PC4_RUNTIME.onMainEvent === "function") {
                    var pc4PausedNow = false;
                    try { pc4PausedNow = ZU_PC4_RUNTIME.engineSnapshot().paused === true; } catch (ePs0) { }
                    ZU_PC4_RUNTIME.onMainEvent({ type: "pause", on: !pc4PausedNow });
                  } else bhvNeutral();
                } catch (ePa) { bhvNeutral(); }
              } else if (id === "quota") {
                if (typeof zuPetQuota !== "undefined" && zuPetQuota && typeof zuPetQuota.manualQuery === "function") {
                  // 没有可查的额度来源时给中性提示，不再静默无动作（真机验收实证）；
                  // 有来源时明细泡由 zuPetQuota 自己出（v600，V2 事实气泡）
                  if (zuPetQuota.manualQuery(rec, actor) === false) {
                    zuMascotPc4FactSay(bhvPk, bhvLangEn ? "No plan quota source is available yet." : "还没有可查看的套餐额度来源。", 6000);
                  }
                } else bhvNeutral();
              } else if (id === "weather") {
                // PC4 V2（X09/D5）：读 pc4View 天气授权/城市 + pc4WeatherRefresh 手动刷新，
                // 结果经事实气泡直出（同额度无来源提示一条通道；署名随泡保留 CC BY 4.0）。
                var bhvWx = null;
                try {
                  var bhvCfgV = (typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.pc4View === "function") ? zuPetClient.pc4View() : null;
                  bhvWx = bhvCfgV && bhvCfgV.environment && bhvCfgV.environment.weather ? bhvCfgV.environment.weather : null;
                } catch (eWv) { bhvWx = null; }
                if (bhvPk && bhvWx && bhvWx.consent === true && bhvWx.city &&
                    typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.pc4WeatherRefresh === "function") {
                  zuPetClient.pc4WeatherRefresh({ consent: true, mode: "manual" }, function (bhvWr) {
                    var bhvSnap = bhvWr && bhvWr.snapshot && typeof bhvWr.snapshot === "object" ? bhvWr.snapshot : null;
                    if (bhvWr && bhvWr.ok === true && bhvSnap) {
                      var bhvLines = [];
                      if (bhvSnap.city) bhvLines.push(bhvSnap.city + (bhvSnap.country ? " · " + bhvSnap.country : ""));
                      if (typeof bhvSnap.temperatureC === "number") bhvLines.push((bhvLangEn ? "Temp " : "气温 ") + bhvSnap.temperatureC + "°C");
                      if (typeof bhvSnap.windKph === "number") bhvLines.push((bhvLangEn ? "Wind " : "风速 ") + bhvSnap.windKph + " km/h");
                      bhvLines.push(bhvLangEn ? "Weather data by Open-Meteo.com" : "天气数据来自 Open-Meteo.com");
                      zuMascotPc4FactSay(bhvPk, bhvLines.join("\n"), 10000);
                    } else if (!(bhvWr && bhvWr.error === "cancelled")) {
                      // 未设城市/同名未选定/退避/网络失败：一律中性提示（v594 语义收拢为 V2 快照缺席）
                      zuMascotPc4FactSay(bhvPk, bhvLangEn ? "Weather is unavailable right now; try again later." : "天气暂时查不到，稍后再试。", 8000);
                    }
                  });
                } else if (bhvPk) {
                  // 未授权：指引到环境区（V2 单入口），不在菜单里隐式同意
                  zuMascotPc4FactSay(bhvPk, bhvLangEn
                    ? "No weather yet: pick a city and allow weather query in ⚙ Pet settings > Environment first."
                    : "还没有天气数据：先在 ⚙ 宠物设置 › 环境 里选择城市并开启天气查询授权。", 8000);
                } else bhvNeutral();
              } else if (typeof id === "string" && id.indexOf("anim:") === 0) {
                // V2 一次性动画：语义 id 走 mascot playAnim（素材映射→FALLBACK_POSE→无动画不空帧）
                if (bhvPk) ZU_MASCOT_PC4_API.playAnim(bhvPk, "m" + Date.now(), id.slice(5));
              } else if (id === "sleep" && bhvPk) {
                if (!bhvAsleep && typeof zuMascotCancelAllDrags === "function") { try { zuMascotCancelAllDrags(true); } catch (eCs1) { } }
                ZU_MASCOT_PC4_API.requestSleepIntent(bhvPk, "manual", !bhvAsleep, "menu");   // PC4：显式操作上报 V2 runtime
              } else if (id === "home") {
                if (rec.isFree) {
                  if (typeof zuMascotFreePlace === "function") { try { zuMascotFreePlace(rec, actor, actor.idx, rec.actors.length); } catch (eHm0) { } }
                } else {
                  actor.x = actor.homeX;
                  actor.userPlaced = false;
                  actor.y = zuMascotGroundY(rec, actor);
                  try {
                    el.style.transition = "";
                    el.style.transform = "translate3d(" + actor.x + "px," + actor.y + "px,0)";
                  } catch (eHm1) { }
                }
              } else if (id === "reload") {
                // V2：强制 pc4-get 重读权威配置并刷新视图缓存（回执经 pc4Absorb 进 pc4View）
                if (typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.pc4Get === "function") {
                  try { zuPetClient.pc4Get(function () { }); } catch (eRl) { }
                }
              } else if (id === "settings") {
                if (typeof instances !== "undefined") {
                  for (var n2 = 0; n2 < instances.length; n2++) {
                    if (instances[n2].openMascotSettings && instances[n2].openMascotSettings(rec.host)) break;
                  }
                }
              } else if (id === "primary" && bhvPk) {
                // V2：roster.primaryPetKey 经 pc4-patch 落盘（期望版本缺省由 client 以缓存 revision 兜底）
                if (typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.pc4Patch === "function") {
                  try {
                    var bhvV = typeof zuPetClient.pc4View === "function" ? zuPetClient.pc4View() : null;
                    var bhvRev = bhvV && typeof bhvV.revision === "number" ? bhvV.revision : undefined;
                    zuPetClient.pc4Patch(bhvRev, { "roster.primaryPetKey": bhvPk }, function (bhvPr) {
                      if (!(bhvPr && bhvPr.ok === true)) {
                        zuMascotPc4FactSay(bhvPk, bhvLangEn ? "Could not set primary pet; try again." : "主伙伴没能设置，请再试一次。", 6000);
                      }
                    });
                  } catch (ePr) { }
                } else bhvNeutral();
              } else if (id === "exit") {
                zuMascotBhvExitActor(rec, actor);
              }
            } catch (eBs) { }
          }
        });
      } catch (eOp) { }
      if (bhvMenu && typeof bhvMenu.close === "function") {
        // 包装 handle.close 立即还原（菜单内部路径由 onClose 钩子即时还原；MenuYieldSync 每拍对账只做兜底）
        var bhvClose0 = bhvMenu.close;
        bhvMenu.close = function (restoreFocus) {
          zuMascotMenuYieldRestore(rec, actor);
          return bhvClose0.call(bhvMenu, restoreFocus);
        };
      }
    };
    var onContextMenu = function (ev) {
      if (ev && ev.preventDefault) ev.preventDefault();
      if (ev && ev.stopPropagation) ev.stopPropagation();
      if (rec.isPreview) return;
      zuPetMenuOpenThis(null);
    };
    // 键盘打开菜单（B-integration §6，contextmenu 键 / Shift+F10）在文档级 onKeyDown 里按悬停 actor 分发：
    // 伙伴节点不可聚焦，绑在节点上的 keydown 在真实宿主里收不到按键（隔离实例实证）。opener 传打开前焦点元素。
    actor.menuKeyOpen = function () {
      var bhvOpener = el;
      try {
        if (typeof document !== "undefined" && document.activeElement && document.activeElement !== document.body) bhvOpener = document.activeElement;
      } catch (eOe) { bhvOpener = el; }
      zuPetMenuOpenThis(bhvOpener);
    };
    el.addEventListener("contextmenu", onContextMenu);
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointercancel", onDragCancel);
    el.addEventListener("lostpointercapture", onDragCancel);
    el.addEventListener("pointerenter", onHoverEnter);
    el.addEventListener("pointerleave", onHoverLeave);
    /* window 指针对（move/up）只在拖拽进行期间挂着：按下进入拖拽时绑（onDown），EndDrag 与 cleanup 幂等解绑——
     * 空闲 actor 零 window 监听（摆件手势 habDown 同款纪律）。每只 actor 各自一对闭包，不设全局单槽。 */
    var dragWinOn = function () {
      if (actor.dragWinBound || typeof window === "undefined" || typeof window.addEventListener !== "function") return;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      actor.dragWinBound = true;
    };
    var dragWinOff = function () {
      actor.dragWinBound = false;
      if (typeof window === "undefined" || typeof window.removeEventListener !== "function") return;
      try { window.removeEventListener("pointermove", onMove); } catch (e) { }
      try { window.removeEventListener("pointerup", onUp); } catch (e) { }
    };
    actor.dragWinOff = dragWinOff;
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      actor.cleanup = function () {
        zuMascotSlingUiRemove(actor);
        if (zuMascotHoverActor === actor) zuMascotHoverActor = null;   // 键盘 T/S 门：防悬空引用（C §6）
        actor.menuKeyOpen = null;
        // 菜单打开期间 actor 被销毁：菜单不认识 actor 生命周期，这里代为关闭（B-integration §6 要点 4）
        if (zuMascotMenuActor === actor && typeof zuPetMenu !== "undefined" && zuPetMenu &&
            typeof zuPetMenu.close === "function") {
          var menuRec = zuMascotMenuRec;
          try { zuPetMenu.close(false); } catch (eMc) { }
          zuMascotMenuYieldRestore(menuRec, actor);   // 菜单缺席/关闭抛错时仍还原（onClose 已还原过则这里空转）
        }
        try { el.removeEventListener("pointerdown", onDown); } catch (e) { }
        try { el.removeEventListener("contextmenu", onContextMenu); } catch (e) { }
        try { el.removeEventListener("pointercancel", onDragCancel); } catch (e) { }
        try { el.removeEventListener("lostpointercapture", onDragCancel); } catch (e) { }
        try { el.removeEventListener("pointerenter", onHoverEnter); } catch (e) { }
        try { el.removeEventListener("pointerleave", onHoverLeave); } catch (e) { }
        dragWinOff();
        actor.torndown = true;
        if (actor.adapter) { try { actor.adapter.dispose(); } catch (e2) { } actor.adapter = null; }
      };
    }
    stage.appendChild(el);
    return actor;
  }

  /* v745（P1-04）：舞台几何变化 → 失效该舞台摆件的几何缓存（下一物理帧刷新，拖拽/落体目标随之更新）。 */
  function habGeomInvalidateFor(rec) {
    if (!rec || !rec.habWrap) return;
    if (typeof rec.habGeomInvalidate === "function") { try { rec.habGeomInvalidate(); } catch (e) { } }
  }

  /* 昼夜摆件交互件（v563~v571 拖拽形态原样恢复）：pointer 事件区分「点击切模式」与「拖拽改位置」（阈值 5px），
   * 偏移存 state.habDragX/habDragY 随 persist 持久化；视口钳制 4px 边距、输入框文字区排斥、
   * pointerup/cancel/blur 统一经 habFinish 落地收口（220ms cubic-bezier 观感）。 */
  function zuMascotCreateHabitatEl(rec, stage) {
    var wrap = document.createElement("div");
    wrap.className = "zu-mascot-hab-wrap";
    var hab = document.createElement("canvas");
    hab.className = "zu-mascot-habitat";
    hab.width = 28;
    hab.height = 28;
    var curHabIdx = (typeof state === "object" && state && typeof state.mascotHabIdx === "number") ? state.mascotHabIdx : zuMascotHabitatIdx;
    var habMode = zuMascotResolveHabitatMode(curHabIdx);
    var lk = ZU_MASCOT_HAB_LIGHTS[habMode] || "";
    if (lk) wrap.setAttribute("data-hab-light", lk);
    hab.setAttribute("data-habitat", habMode);
    wrap.setAttribute("title", zuMascotHabitatTitle(habMode));
    var habCycle = function () {
      var baseIdx = (typeof state === "object" && state && typeof state.mascotHabIdx === "number") ? state.mascotHabIdx : zuMascotHabitatIdx;
      var nextIdx = baseIdx < 0
        ? (ZU_MASCOT_HABITATS.indexOf(zuMascotResolveHabitatMode(-1)) + 1) % ZU_MASCOT_HABITATS.length
        : (baseIdx + 1) % ZU_MASCOT_HABITATS.length;
      zuMascotHabitatIdx = nextIdx;
      if (typeof state === "object" && state) state.mascotHabIdx = nextIdx;
      if (typeof persist === "function") try { persist(); } catch (e) { }
      var nextMode = zuMascotResolveHabitatMode(nextIdx);
      var nextLk = ZU_MASCOT_HAB_LIGHTS[nextMode] || "";
      if (nextLk) wrap.setAttribute("data-hab-light", nextLk);
      else wrap.removeAttribute("data-hab-light");
      hab.setAttribute("data-habitat", nextMode);
      wrap.setAttribute("title", zuMascotHabitatTitle(nextMode));
      zuMascotDrawHabitat(hab.getContext ? hab.getContext("2d") : null, nextMode, zuMascotTickIdx);
    };
    var habOff = { x: 0, y: 0 };
    if (typeof state === "object" && state) {
      if (typeof state.habDragX === "number") habOff.x = state.habDragX;
      if (typeof state.habDragY === "number") habOff.y = state.habDragY;
      /* v571 y = habGroundY 的合法值（随胶囊/队列 lift 变化）；舞台高度变化时 habSyncGround 对齐，旧版悬空值一并拉回地面。 */
    }
    if (habOff.x || habOff.y) wrap.style.transform = "translate(" + habOff.x + "px," + habOff.y + "px)";
    /* v565 视口钳制；v730 收窄：拖拽与恢复不出宿主容器（输入卡容器矩形，4px 边距）——摆件属于
     * 伙伴小窝，拖出容器会被宿主侧栏等更高层 DOM 遮住（真机实证：拖到左侧栏后 wrap 中心
     * elementFromPoint 命中侧栏滚动容器，肉眼「消失」且坏位被 persist 记住）。容器不可量时退回
     * 全视口钳制兜底；基准位由调用方给——拖拽中用 habDown 捕获的基准（rect 一旦被中途 transform
     * 污染，反推会逐事件复利漂移）。 */
    var habClamp = function (nx, ny, bx, by) {
      try {
        var r = wrap.getBoundingClientRect();
        var w = (r && r.width) || 28, h = (r && r.height) || 28;
        var cr = null, irTop = null;
        try {
          var host = zuMascotStageHost(stage);
          cr = host && host.getBoundingClientRect ? host.getBoundingClientRect() : null;
          var inputEl = null, hop = host;
          while (hop && hop !== document.body && !inputEl) {
            inputEl = hop.querySelector("[contenteditable='true'],textarea,input[type='text']");
            if (!inputEl) hop = hop.parentElement;
          }
          if (inputEl && inputEl.getBoundingClientRect) {
            var irC = inputEl.getBoundingClientRect();
            irTop = irC && irC.height ? irC.top : null;
          }
        } catch (eH) { }
        var vw = window.innerWidth || 0, vh = window.innerHeight || 0;
        if (cr && cr.width > w + 8 && cr.height > h + 8) {
          nx = Math.max(Math.min(nx, cr.right - bx - w - 4), cr.left - bx + 4);
          /* v734：y 上限=输入框文字区顶缘——v731 用容器底当边界，与 v563 输入框排斥互相拉扯，
           * 残余重叠会把摆件压进输入框（真机实证拖拽中摆件出现输入框内、松手才回位）。
           * 摆件的竖向活动带=舞台底部到文字区顶缘；落地的 lift 语义（habGroundY）不受钳制。 */
          var yMax = (irTop != null) ? irTop - by - h - 2 : (cr.bottom - by - h - 4);
          var yMin = (vh > h + 8) ? (4 - by) : -by;
          /* v734b：只封顶不设 cr.top 底限——容器顶在舞台下方，做下限会与文字区上限倒挂
           * （max 分支把 y 恒抬回 84.5px，钳制形同虚设，真机实证）；上拖自由度由视口兜底管。
           * 补视口顶界 yMin：历史坏档（如曾飞到窗口左上角外）重建自救时可拉回视口内。 */
          ny = (yMax >= yMin) ? Math.max(yMin, Math.min(ny, yMax)) : Math.min(ny, yMax);
          return { x: nx, y: ny };
        }
        if (vw < w + 8 || vh < h + 8) return { x: nx, y: ny };
        nx = Math.max(Math.min(nx, vw - bx - w - 4), 4 - bx);
        ny = Math.max(Math.min(ny, vh - by - h - 4), 4 - by);
      } catch (eC) { }
      return { x: nx, y: ny };
    };
    var habClampTries = 0;
    var habClampRestore = function () {
      if (!wrap.isConnected) return;
      /* v730 遮挡自救：历史坏档（v729 及以前拖进宿主侧栏等被遮区域）在重建后肉眼「消失」——
       * 重建帧中心点命中的元素不在 wrap 内即视为被遮，回默认停靠位并归档，老坏档免手动救援。 */
      try {
        if (typeof document !== "undefined" && typeof document.elementFromPoint === "function") {
          var vr = wrap.getBoundingClientRect();
          var hitEl = (vr && vr.width) ? document.elementFromPoint(vr.left + vr.width / 2, vr.top + vr.height / 2) : null;
          if (hitEl && hitEl !== wrap && !wrap.contains(hitEl)) {
            habOff.x = 0; habOff.y = 0;
            wrap.style.transform = "translate(0px, 0px)";
            if (typeof state === "object" && state) { state.habDragX = 0; state.habDragY = 0; }
            if (typeof persist === "function") try { persist(); } catch (eP2) { }
            return;
          }
        }
      } catch (eV) { }
      var r = null;
      try { r = wrap.getBoundingClientRect(); } catch (eR) { }
      if (r && r.width) {
        var cl = habClamp(habOff.x, habOff.y, r.left - habOff.x, r.top - habOff.y);
        if (cl.x !== habOff.x || cl.y !== habOff.y) {
          habOff.x = cl.x; habOff.y = cl.y;
          wrap.style.transform = "translate(" + habOff.x + "px," + habOff.y + "px)";
          if (typeof state === "object" && state) { state.habDragX = habOff.x; state.habDragY = habOff.y; }
          if (typeof persist === "function") try { persist(); } catch (e) { }
        }
        return;
      }
      if (habClampTries++ < 10 && typeof requestAnimationFrame === "function") requestAnimationFrame(habClampRestore);
    };
    if ((habOff.x || habOff.y) && typeof requestAnimationFrame === "function") requestAnimationFrame(habClampRestore);
    /* v571 摆件地面：transform x 以 wrap 右端为基准（恒负值），对 zuMascotGroundY 的区间判定而言
     * 永远等于「dock 区间外」——地面即 lift − queueLift（贴输入卡顶缘），无 lift 时 0（舞台底=同一位置）。
     * 不依赖 targetLeft：首轮 AdjustStage 时它尚未赋值，走 groundY 会错把合法存档 y 覆盖成 0（v570 回归）。 */
    var habGroundY = function () {
      return rec.lift ? Math.max(0, rec.lift - (rec.queueLift || 0)) : 0;
    };
    /* 舞台高度变化（胶囊/队列出现消失）时同步摆件到新地面；拖拽/弹簧落体中不动 */
    rec.habSyncGround = function () {
      if (dragSt || habSpring || habDrop || !wrap.isConnected) return;
      var gy = habGroundY();
      if (gy !== habOff.y) {
        habOff.y = gy;
        wrap.style.transform = "translate(" + habOff.x + "px," + gy + "px)";
        if (typeof state === "object" && state) { state.habDragX = habOff.x; state.habDragY = gy; }
        if (typeof persist === "function") try { persist(); } catch (e) { }
      }
    };
    var dragSt = null;
    /* v735/v744 弹簧拖拽基础设施：habSpring=物理体（transform 平移坐标系），habTarget=指针目标（排斥+钳制后）。
     * v745 Habitat Runtime：几何缓存（habGeom）——物理帧零 DOM 查询，稳定布局下 tick 只做数值积分与视觉写入；
     * 手势相 habPhase 走 05-pet-habitat-core 纯状态机（P1-02）。 */
    var habSpring = null;
    var habTarget = { x: 0, y: 0 };
    var habRaf = 0;
    var habPhase = ZU_HAB_PHASE.IDLE;
    var habGeom = { dirty: true, hostRect: null, inputTop: null, vpW: 0, vpH: 0, bounds: { ok: false } };
    var habGeomRefresh = function () {
      try {
        var host = zuMascotStageHost(stage);
        var cr = host && host.getBoundingClientRect ? host.getBoundingClientRect() : null;
        var inputEl = null, hop = host;
        while (hop && hop !== document.body && !inputEl) {
          inputEl = hop.querySelector ? hop.querySelector("[contenteditable='true'],textarea,input[type='text']") : null;
          if (!inputEl) hop = hop.parentElement;
        }
        var irC = null;
        if (inputEl && inputEl.getBoundingClientRect) {
          try { var rI = inputEl.getBoundingClientRect(); irC = rI && rI.height ? { left: rI.left, right: rI.right, top: rI.top, bottom: rI.bottom, height: rI.height } : null; } catch (eI2) { }
        }
        var originX = null, originY = null;
        var sr = stage.getBoundingClientRect ? stage.getBoundingClientRect() : null;
        if (sr && (sr.width > 0 || sr.height > 0 || sr.left !== 0 || sr.top !== 0)) {
          /* 升层舞台（isLifted）挂在 document.body 且 position:fixed，stage.offsetLeft/Top 已是视口坐标；
           * 再加 cr.left/top 会双倍叠加把合法活动区推成巨大负数。直接以 stage 视口矩形 + wrap 布局偏移为准，
           * 兼容升层、非升层与 free 舞台。 */
          originX = sr.left + (stage.clientLeft || 0) + (wrap.offsetLeft || 0);
          originY = sr.top + (stage.clientTop || 0) + (wrap.offsetTop || 0);
        } else if (cr) {
          originX = cr.left + (stage.offsetLeft || 0) + (wrap.offsetLeft || 0);
          originY = cr.top + (stage.offsetTop || 0) + (wrap.offsetTop || 0);
        }
        habGeom.hostRect = cr ? { left: cr.left, right: cr.right, top: cr.top, bottom: cr.bottom, width: cr.width } : null;
        habGeom.inputRect = irC;
        habGeom.inputTop = irC ? irC.top : null;
        habGeom.vpW = window.innerWidth || 0; habGeom.vpH = window.innerHeight || 0;
        habGeom.originX = originX; habGeom.originY = originY;
        var vb = zuHabBounds(habGeom.hostRect, habGeom.inputTop, habGeom.vpW, habGeom.vpH, 28, 28);
        habGeom.bounds = (vb.ok && originX != null) ? {
          minX: vb.minX - originX, maxX: vb.maxX - originX,
          minY: vb.minY - originY, maxY: vb.maxY - originY, ok: true
        } : { ok: false };
      } catch (eG2) { habGeom.bounds = { ok: false }; }
      habGeom.dirty = false;
    };
    var habGeomInvalidate = function () { habGeom.dirty = true; };
    var habSpringPreset = function () {
      try {
        var c = zuMascotPhysCfg();
        return c.enabled !== false ? zuPetPhysPreset(c.preset) : null;
      } catch (ePs) { return null; }
    };
    var habSpringStop = function () {
      if (habRaf && typeof cancelAnimationFrame === "function") { try { cancelAnimationFrame(habRaf); } catch (eRf) { } }
      habRaf = 0;
    };
    var habDrop = null;   // v736：松手落体态 {x, y=地面}——欠阻尼弹簧自由落回，自带加速下落与过冲回弹
    var habSpringTick = function (ts) {
      habRaf = 0;
      if (habPhase === ZU_HAB_PHASE.DISPOSED) return;
      if (!wrap.isConnected) {   // v745：teardown 自愈（ Habitat 生命周期 P1-03）
        habSpringStop(); habSpring = null; habDrop = null; dragSt = null;
        habPhase = ZU_HAB_PHASE.DISPOSED; rec.habPhase = habPhase;
        return;
      }
      if (!habSpring || typeof requestAnimationFrame !== "function") return;
      var preset = habSpringPreset();
      if (!preset) {
        /* v743：物理预设中途被关也贴地落档（与「绝不悬停半空」注释一致），不停在半空。 */
        habSpring.y = habGroundY(); habOff.y = habSpring.y;
        wrap.style.transform = "translate(" + Math.round(habSpring.x) + "px," + habSpring.y + "px)";
        habSpringStop(); habSpring = null; habDrop = null; rec.habDrop = null;
        habPhase = ZU_HAB_PHASE.IDLE; rec.habPhase = habPhase;   // v746（P2-4）：观测口径同步
        if (typeof state === "object" && state) { state.habDragX = habOff.x; state.habDragY = habOff.y; }
        if (typeof persist === "function") try { persist(); } catch (eP4) { }
        return;
      }
      if (habGeom.dirty) habGeomRefresh();
      var dtSec = habSpring.lastT ? Math.min(0.05, Math.max(0.001, (ts - habSpring.lastT) / 1000)) : 0.016;
      habSpring.lastT = ts;
      /* v736 悬空自愈：up 丢失（截图/通知抢指针）时 dragSt 已被 blur/cancel 收口，落体态继续追地面，绝不悬停半空。 */
      if (!dragSt && !habDrop) habDrop = { x: habOff.x, y: habGroundY(), hit: false };
      var tx = habDrop ? habDrop.x : habTarget.x;
      var ty = habDrop ? habDrop.y : habTarget.y;
      var vyBefore = habSpring.vy;
      /* v736b：落体态专用软弹簧——bouncy 预设 ζ≈0.92 近临界几乎无过冲（真机实证落底无弹跳）；
       * 降阻尼到欠阻尼档，掉落更从容、触地过冲回弹 1-2 次肉眼可见。 */
      var dropPreset = habDrop ? { k: 110, c: 12, restitution: preset.restitution, power: 1, squash: preset.squash } : preset;
      /* v745：物理帧唯一入口=zuHabSpringStep（积分+统一边界求解），零 DOM 几何查询（P2-04 几何缓存）。 */
      zuHabSpringStep(habSpring, tx, ty, zuPetPhysStepSpring, dropPreset, dtSec, habGeom.bounds);
      habOff.x = habSpring.x; habOff.y = habSpring.y;
      wrap.style.transform = "translate(" + Math.round(habSpring.x) + "px," + habSpring.y + "px)";
      if (habDrop) {
        /* v740 串行化：触地只记峰值速度（Q 弹强度依据），不立即压扁——弹跳位移与形变叠加会抖。 */
        if (vyBefore > ZU_HAB_SQ_SOFT_SPEED && habSpring.y >= habDrop.y - 2) habDrop.impactVy = Math.max(habDrop.impactVy || 0, vyBefore);
        if (zuHabDropSettled(habSpring, habDrop.y)) {
          habSpring.y = habDrop.y;
          habOff.x = habSpring.x; habOff.y = habSpring.y;
          wrap.style.transform = "translate(" + Math.round(habSpring.x) + "px," + habSpring.y + "px)";
          habSpringStop(); habSpring = null;
          if (habDrop.impactVy) {
            habSquashStart(habDrop.impactVy, preset);   // 有峰值冲击才进 SQUASHING（done 由 sq 收尾发射）
            habDrop = null; rec.habDrop = null;
            habPhase = ZU_HAB_PHASE.SQUASHING; rec.habPhase = habPhase;
          } else {
            /* 轻落地无 squash 动画——置 SQUASHING 将永等不到 done（相卡死），直接回 IDLE。 */
            habDrop = null; rec.habDrop = null;
            habPhase = ZU_HAB_PHASE.IDLE; rec.habPhase = habPhase;
          }
          if (typeof state === "object" && state) { state.habDragX = habOff.x; state.habDragY = habOff.y; }
          if (typeof persist === "function") try { persist(); } catch (eP3) { }
          return;
        }
      }
      habRaf = typeof requestAnimationFrame === "function" ? requestAnimationFrame(habSpringTick) : 0;
    };
    /* v736 落地 Q 弹： squash 曲线与宠物同一套纯函数（zuPetPhysSquashFor/Scale），transform-origin 脚底。 */
    var habSquashStart = function (impactPxS, preset) {
      /* v733 语义：宠物系统忽略系统减少动态，落地 Q 弹照常。 */
      var sqR = zuPetPhysSquashFor(impactPxS, preset);   // 返回 {amount, durationMs}（与宠物调用处同款拆字段）
      var amount = sqR && sqR.amount;
      var dur = (sqR && sqR.durationMs) || 220;
      if (!(amount > 0)) return;
      try { wrap.style.transformOrigin = "50% 100%"; } catch (eO) { }   // 脚底压扁（与宠物 actor 同款）
      var t0 = (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();
      var sq = function (ts) {
        if (!wrap.isConnected) { wrap.style.scale = ""; return; }   // v746：teardown 自愈（P2-5）
        var u = (ts - t0) / dur;
        if (u >= 1) {
          wrap.style.scale = "";
          habPhase = zuHabGestureNext(habPhase, "done"); rec.habPhase = habPhase;   // P1：SQUASHING→IDLE 发射点
          return;
        }
        try {
          var sc = zuPetPhysSquashScale(amount, u);
          /* v742：只压纵向（sx 恒 1）——squash 的横向拉宽/缩窄过冲在窄高小件上就是「左右闪烁」
           * （真机 MutationObserver 实证 sx 1.02→1.12→0.99 快速变宽），纵向「墩一下」保留弹性观感。 */
          wrap.style.scale = "1 " + sc.sy.toFixed(3);
        } catch (eSq) { wrap.style.scale = ""; return; }
        requestAnimationFrame(sq);
      };
      requestAnimationFrame(sq);
    };
    var habDown = function (ev) {
      if (ev.button !== undefined && ev.button !== 0) return;
      ev.stopPropagation();
      wrap.style.transition = "";   // v569 清掉上次落地动画残留，保证跟手
      habPhase = zuHabGestureNext(habPhase, "down"); rec.habPhase = habPhase;
      if (habPhase === ZU_HAB_PHASE.DISPOSED) return;
      try { wrap.style.scale = ""; wrap.style.transition = ""; } catch (eSc2) { }   // v746（P2-01）：再抓清形变/过渡残留
      habGeomInvalidate(); habGeomRefresh();   // P1-02：起拖即校验几何（P2-04 允许的失效点）
      /* v745（P2-05）：历史/存档位置过统一边界校验——NaN/越界在起拖前归位，不带入物理帧。 */
      if (habGeom.bounds.ok) {
        var vh2 = zuHabValidHistory(habOff.x, habOff.y, habGeom.bounds, 0, habGroundY());
        if (vh2.x !== habOff.x || vh2.y !== habOff.y) { habOff.x = vh2.x; habOff.y = vh2.y; }
      }
      dragSt = { x: ev.clientX, y: ev.clientY, ox: habOff.x, oy: habOff.y, moved: false, bx: 0, by: 0, bw: 28, bh: 28, pid: ev.pointerId };
      try {
        var r0 = wrap.getBoundingClientRect();
        dragSt.bx = r0.left - habOff.x; dragSt.by = r0.top - habOff.y;
        dragSt.bw = r0.width || 28; dragSt.bh = r0.height || 28;
      } catch (eD) { }
      /* v735：弹簧拖拽（与宠物同款 zuPetPhysStepSpring，手感随 ⚙ 物理预设联动）——指针只定目标，
       * rAF 循环步进弹簧并做边界碰撞反弹；物理预设 off / 无 rAF 时退回 v563 直跟。 */
      habSpring = null; habDrop = null; rec.habDrop = null;   // v746（P2-3）：再抓清落体态（rec 桥接同步）
      var habPresetNow = habSpringPreset();
      if (habPresetNow && typeof requestAnimationFrame === "function") {
        habSpring = { x: habOff.x, y: habOff.y, vx: 0, vy: 0, lastT: 0 };
        habTarget.x = habOff.x; habTarget.y = habOff.y;
        if (!habRaf && typeof requestAnimationFrame === "function") habRaf = requestAnimationFrame(habSpringTick);
      }
      try { wrap.setPointerCapture(ev.pointerId); } catch (e) { }
      wrap.addEventListener("pointermove", habMove);
      wrap.addEventListener("pointerup", habUp);
      wrap.addEventListener("pointercancel", habCancel);
      wrap.addEventListener("lostpointercapture", habCancel);   // v745（P1-02）：capture 丢失同取消出口
      /* v569 真机缺口：截图/通知/切窗会抢走指针（pointerup 永不到达），blur 时照常落地收口 */
      window.addEventListener("blur", habWinBlur);
    };
    var habWinBlur = function () {
      if (!dragSt) return;
      habFinish({ pointerId: dragSt.pid }, true);
    };
    var habMove = function (ev) {
      if (!dragSt) return;
      if (ev.pointerId != null && dragSt.pid != null && ev.pointerId !== dragSt.pid) return;   // v748（MINOR-5）：异指针 move 不驱动手势
      var dx = ev.clientX - dragSt.x, dy = ev.clientY - dragSt.y;
      if (!dragSt.moved && Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
      if (!dragSt.moved) {
        /* P0-2 修复：越阈即迁移 PRESSED→DRAGGING——否则 up 时状态机落到 IDLE，
         * DROPPING 永不可达、弹簧落体整条链死亡（对抗审查实证）。 */
        habPhase = zuHabGestureNext(habPhase, "move-beyond"); rec.habPhase = habPhase;
      }
      dragSt.moved = true;
      var nx = dragSt.ox + dx, ny = dragSt.oy + dy;
      /* v563 约束：不能进输入框文字区。v745：相交判定与 yMax 全部走几何缓存（habGeom.inputRect/bounds），
       * 稳定布局下拖拽事件路径零 DOM 几何查询（P2-04）。 */
      var irC = habGeom.inputRect;
      if (irC) {
        var hrL = dragSt.bx + nx, hrR = hrL + dragSt.bw, hrT = dragSt.by + ny, hrB = hrT + dragSt.bh;
        if (hrR > irC.left && hrL < irC.right && hrB > irC.top && hrT < irC.bottom) {
          var pL = hrR - irC.left, pR = irC.right - hrL, pU = hrB - irC.top, pD = irC.bottom - hrT;
          var minP = Math.min(pL, pR, pU, pD);
          if (minP === pL) nx -= pL; else if (minP === pR) nx += pR;
          else if (minP === pU) ny -= pU; else ny += pD;
        }
        /* v734：无论相交与否，拖拽中一律压在文字区顶缘之上（防任何路径把 y 拉回文字带）。 */
        ny = Math.min(ny, irC.top - dragSt.by - (dragSt.bh || 28) - 2);
      }
      if (habGeom.bounds.ok) nx = Math.max(habGeom.bounds.minX, Math.min(habGeom.bounds.maxX, nx));
      /* v735：弹簧拖拽=指针只定目标，位置交 habSpringTick 弹簧步进（含边界碰撞反弹）。 */
      if (habSpring) {
        habTarget.x = nx; habTarget.y = ny;
        return;
      }
      var clH = habClamp(nx, ny, dragSt.bx, dragSt.by);
      nx = clH.x; ny = clH.y;
      habOff.x = nx; habOff.y = ny;
      wrap.style.transform = "translate(" + nx + "px," + ny + "px)";
    };
    var habUp = function (ev) { habFinish(ev, false); };
    var habCancel = function (ev) { habFinish(ev, true); };
    /* v569 统一出口（仿 zuMascotEndDrag）：pointerup / pointercancel / window blur 全部经此收口——
     * 抢指针的场景（截图、通知、切窗）pointerup 永不到达，cancel/blur 也按同款落地，不留悬空。 */
    /* v745（P1-02）：手势生命周期与物理动画生命周期彻底分离——统一终止出口（幂等）：
     * 验证活动手势与 pointerId → 解除全部监听 → 安全释放 Pointer Capture → 状态转换。
     * 落体动画可以在手势资源释放后继续运行（不持指针资源）。 */
    var habFinishGesture = function (reason, pointerId) {
      if (!dragSt) return false;                                 // 幂等：无活动手势
      if (pointerId != null && dragSt.pid != null && pointerId !== dragSt.pid) return null;   // 非活动指针：拒绝（三态，与有效轻点区分）
      try { wrap.releasePointerCapture(dragSt.pid); } catch (e) { }   // 释放可能再次触发 lostpointercapture，本函数可重入（dragSt 已空即 return）
      wrap.removeEventListener("pointermove", habMove);
      wrap.removeEventListener("pointerup", habUp);
      wrap.removeEventListener("pointercancel", habCancel);
      wrap.removeEventListener("lostpointercapture", habCancel);   // P1 修复：up 后隐式释放必发 lostpointercapture，不摘则假 up 走轻点分支误触换款
      window.removeEventListener("blur", habWinBlur);
      var wasMoved = !!dragSt.moved;
      var pid = dragSt.pid;
      dragSt = null;   // 手势归属清空；落体循环可继续（不持有已结束手势的资源）
      habPhase = zuHabGestureNext(habPhase, reason === "cancel" ? "cancel" : "up"); rec.habPhase = habPhase;
      if (habPhase === ZU_HAB_PHASE.DROPPING && habSpring) {
        habSpring.vx = 0;   // v741：松手=从松手点竖直下落——甩尾横向初速不带入落体（否则 x 绕落点自由摆动，观感即「左右瞬移」）
        habSpring.svx = 0;
        if (habGeom.dirty) habGeomRefresh();
        var safeLift = rec.lift ? Math.max(rec.queueLift || 0, rec.lift) : 0;
        habDrop = { x: habOff.x, y: zuHabGroundY(safeLift, rec.queueLift, habGeom.bounds), hit: false, impactVy: 0 };
        rec.habDrop = habDrop;   // v745：落体态桥接到 rec（测试与外部可观测）
        if (!habRaf && typeof requestAnimationFrame === "function") habRaf = requestAnimationFrame(habSpringTick);
        return true;
      }
      habSpringStop(); habSpring = null; habDrop = null; rec.habDrop = null;   // 直跟路径：拖拽结束停弹簧循环，落地动画照旧
      return { moved: wasMoved, pid: pid, cancelled: reason === "cancel" };
    };
    var habFinish = function (ev, cancelled) {
      var r = habFinishGesture(cancelled ? "cancel" : "up", ev && ev.pointerId);   // v745：reason 与活动 pointerId 按签名传入
      if (r === true) return;   // 弹簧落体态：后续动画由 habSpringTick 驱动
      if (r === false) return;   // P1 修复：迟到事件（无活动手势）——不得落入轻点分支误触换款
      /* v745：r 为 habFinishGesture 返回（{moved,pid,cancelled}）——dragSt 已在内部清空，
       * 落体态返回 true 由 habSpringTick 接管；此处只处理直跟（物理 off/无弹簧）路径。 */
      if (r === null) return;   // v746（P2-1）：异指针拒绝——不得落入轻点分支误触换款
      var wasMoved = !!(r && r.moved);
      var wasCancelled = !!(r && r.cancelled);
      if (wasMoved && !wasCancelled && !habSpring) {
        habPhase = ZU_HAB_PHASE.IDLE; rec.habPhase = habPhase;   // v746（第三轮 P2-2）：直跟落位后观测相回 IDLE
        habOff.y = habGroundY();
        if (typeof state === "object" && state) { state.habDragX = habOff.x; state.habDragY = habOff.y; }
        if (typeof persist === "function") try { persist(); } catch (e) { }
        if (typeof setTimeout === "function") {
          wrap.style.transition = "transform 220ms cubic-bezier(.3,0,.7,1)";
          wrap.style.transform = "translate(" + habOff.x + "px," + habOff.y + "px)";
          var habDropT = setTimeout(function () {
            wrap.style.transition = "";
            if (typeof clearTimeout === "function") clearTimeout(habDropT);
          }, 240);
          if (habDropT && typeof habDropT.unref === "function") habDropT.unref();
        } else {
          wrap.style.transform = "translate(" + habOff.x + "px," + habOff.y + "px)";
        }
      } else if (!wasMoved && !wasCancelled) {
        habPhase = zuHabGestureNext(habPhase, "done"); rec.habPhase = habPhase;
        habCycle();   // 轻点（未过拖拽阈值）=换款一次
      } else {
        habPhase = ZU_HAB_PHASE.IDLE; rec.habPhase = habPhase;   // 取消：位置保留
      }
      /* v745：dragSt 已在 habFinishGesture 内按 pointerId 验证后清空——此处禁止尾部脏写
       * （真机/合成实证：异指针 up 经此行清掉手势归属后，活动指针 up 空跑、监听常驻）。 */
    };
    wrap.addEventListener("pointerdown", habDown);
    wrap.appendChild(hab);
    stage.appendChild(wrap);
    rec.habGeomInvalidate = function () { habGeomInvalidate(); };   // v745：几何失效桥接（AdjustStage/舞台变化经 rec 调用）
    rec.habWrap = wrap;
    rec.habitat = hab;
    rec.habitatCtx = hab.getContext ? hab.getContext("2d") : null;
    rec.habitatCleanup = function () {
      /* v745（P1-03）：统一 Dispose——幂等清全量（监听/弹簧循环/落体态/手势/相/视觉残留/引用）。 */
      habSpringStop(); habSpring = null; habDrop = null; dragSt = null; rec.habDrop = null;
      habPhase = ZU_HAB_PHASE.DISPOSED; rec.habPhase = habPhase;
      try { wrap.style.scale = ""; } catch (eSc) { }
      try { wrap.style.transition = ""; } catch (eTr) { }
      rec.habWrap = rec.habitat = rec.habitatCtx = null;
      try { wrap.removeEventListener("pointerdown", habDown); } catch (e) { }
      try { wrap.removeEventListener("pointermove", habMove); } catch (e2) { }
      try { wrap.removeEventListener("pointerup", habUp); } catch (e3) { }
      try { wrap.removeEventListener("pointercancel", habCancel); } catch (e4) { }
      try { wrap.removeEventListener("lostpointercapture", habCancel); } catch (e4b) { }
      try { window.removeEventListener("blur", habWinBlur); } catch (e5) { }
    };
  }

  function zuMascotPopulateStage(rec) {
    if (!rec || !rec.stage) return;
    for (var i = 0; i < rec.actors.length; i++) {
      if (rec.actors[i].cleanup) rec.actors[i].cleanup();
      try { if (rec.actors[i].el && rec.actors[i].el.remove) rec.actors[i].el.remove(); } catch (e) { }
    }
    rec.actors = [];
    rec.targetLeft = rec.targetRight = rec.dockLeft = rec.dockRight = null;
    rec.dockSeen = false; rec.dockN = 0;   // v705 重铺＝新演员集新自举（与 dock 重映射注释的「舞台重建」口径一致）
    rec.liftCheckAt = 0;
    if (zuMascotEnvFx && zuMascotEnvFxHost === rec.stage) zuMascotEnvFxDispose();   // X09：innerHTML 重铺会带走本舞台的环境层画布；只清本舞台拥有的层（P1 复用 owner：不殃及挂在他舞台的层，下一拍 EnvFxSync reattach 补挂）
    if (rec.habitatCleanup) { rec.habitatCleanup(); rec.habitatCleanup = null; }   // v743：重铺前清摆件弹簧态（重建走下方 CreateHabitatEl）
    rec.habWrap = rec.habitat = rec.habitatCtx = null;
    rec.fx = null; rec.fxCtx = null; rec.sparks = [];   // 重铺前清离屏火花画布引用，防游离画布空转清屏
    rec.stage.innerHTML = "";
    // placement:"free" 时全部启用键迁往窗口级舞台，composer 舞台保持空壳（切回即恢复，§9.5）
    var list = rec.isFree ? [] : (zuMascotPlacement() === "free" ? [] : zuMascotActiveList());
    rec.modeKey = zuMascotMode();
    rec.stageKey = zuMascotStageKey();
    for (var j = 0; j < list.length; j++) {
      var na = zuMascotCreateActor(rec, rec.stage, list[j], j, list.length);
      rec.actors.push(na);
      if (na.entry) zuMascotAttachSprite(rec, na);
    }
    if (list.length > 0 && zuMascotHabitatEnabled() && typeof ZU_HAB_PHASE !== "undefined") {
      zuMascotCreateHabitatEl(rec, rec.stage);   // 分片缺席 no-op（同上守卫惯例）
      if (rec.habWrap && rec.habSyncGround) rec.habSyncGround();
    }
    rec.cv = rec.actors[0] ? rec.actors[0].cv : null;
    zuMascotDiagActors();
    zuMascotPetUiSync();
  }

  function zuMascotCreateStage(hostEl) {
    var stage = document.createElement("div");
    stage.className = ZU_MASCOT_STAGE_CLS;
    stage.setAttribute("data-zusage-mascot-gen", String(MY_GEN));
    stage.setAttribute("aria-hidden", "true");
    var rec = {
      host: hostEl, stage: stage, actors: [], cv: null, modeKey: "", stageKey: "",
      taskPose: "", taskPoseSince: 0, sentTurnKey: null, sentSpritePhase: null, isFree: false, liftHidden: false, isLifted: true
    };
    var liftRoot = document.body || document.documentElement;
    if (liftRoot) {
      stage.className += " zu-mascot-lift";
      stage.setAttribute("data-zusage-mascot-lift", "1");   // 测试与取证按属性找升层舞台（夹具选择器只认 tag／.class／[attr]）
      liftRoot.appendChild(stage);   // 升层：见 CSS 注释
    } else {
      rec.isLifted = false;   // 无 body 的受限文档：退回宿主内、沿用纯 CSS 布局（层级仍在雪景之下）
      if (typeof getComputedStyle === "function") { try { var cs0 = getComputedStyle(hostEl); if (cs0 && cs0.position === "static") hostEl.style.position = "relative"; } catch (e0) { } }
      hostEl.appendChild(stage);
    }
    zuMascotSyncLift(rec, true);
    zuMascotPopulateStage(rec);
    return rec;
  }

  /* 升层舞台的几何镜像：舞台本该贴在宿主（输入面）上方一条（left/right 内缩、bottom:100%、高 STAGE_H），
   * 挂到 body 后由本函数每拍按宿主客户矩形摆位。宿主不合法（断连、被 inert 工作区覆盖、零矩形、礼貌隐藏）
   * 时整台隐藏——原先靠「舞台是宿主后代」随宿主一起不可见，升层后必须显式收口，否则会留下幽灵伙伴。 */
  function zuMascotSyncLift(rec, full) {
    var stage = rec && rec.stage, host = rec && rec.host;
    if (!stage || !host || !rec.isLifted) return;
    if (stage.parentNode !== (document.body || document.documentElement)) return;   // 退回宿主内的受限环境：走纯 CSS 布局
    var st = stage.style;
    /* 抬升量＝伙伴自己的让位（rec.lift：排队盒／问询面板／状态行）＋12 号域快速让位钩子写的内联 margin-bottom
     *（v780「宠物踩胶囊顶」，8Hz 量「脚底−行顶」）。固定定位＋显式 top 下 margin-bottom 本身不再移舞台，
     * 这里把它折算成上移量，钩子的量法（脚底已含抬升、再加回 cur 还原未抬升脚底）照旧成立。
     * 快路径（动画期每个物理步）：宿主矩形沿用上次对账的缓存，只在抬升量变了时重摆——物理帧零几何查询（specs/pixel-mascot.md）。 */
    var raise = (rec.lift || 0) + (parseFloat(st.marginBottom) || 0);
    if (!full && rec.liftHr && rec.liftRaise === raise) return;
    if (!full && rec.liftHr) { zuMascotLiftPlace(rec, rec.liftHr, raise); return; }
    var legal = false, hr = null;
    try {
      legal = zuMascotStageSceneLegal(rec);
      if (legal && typeof host.getBoundingClientRect === "function") {
        hr = host.getBoundingClientRect();
        if (!hr || !(hr.width > 0 && hr.height > 0)) legal = false;   // 真实宿主隐藏（display:none／未布局）＝零客户矩形
        else if (typeof getComputedStyle === "function") legal = zuMascotHostPainted(host);
      }
    } catch (e) { legal = false; }
    if (!legal) {
      rec.liftHr = null;
      if (st.display !== "none") st.display = "none";   // 整台隐藏：原先靠「舞台是宿主后代」随宿主一起不可见，升层后必须显式收口
      return;
    }
    if (st.display) st.display = "";
    if (!hr) return;   // 无几何接口的受限环境（夹具）：只管显隐，不摆位
    rec.liftHr = { left: hr.left, top: hr.top, width: hr.width };
    zuMascotLiftPlace(rec, rec.liftHr, raise);
  }

  /* 宿主自身可见，但祖先以 visibility:hidden／opacity:0 藏起来时（转场淡出、接管动画）宿主矩形照常非零——
   * visibility 是继承属性，查宿主即可；opacity 不继承，沿祖先链走到 body（有界 32，命中即停）。只在总拍对账里做。 */
  function zuMascotHostPainted(host) {
    var n = host, guard = 0;
    while (n && guard++ < 32) {
      var cs = getComputedStyle(n);
      if (!cs) return true;
      if (cs.visibility === "hidden" || cs.opacity === "0") return false;
      if (n === document.body) break;
      n = n.parentElement || n.parentNode || null;
    }
    return true;
  }

  /* 摆位（同值不重复写）：舞台本该贴在宿主（输入面）上方一条——左右内缩 INSET、底边贴宿主 padding box 顶再上移 raise、高 STAGE_H。
   * getBoundingClientRect 是 border 盒，原 CSS 的定位基准是 padding 盒，差一个宿主边框宽（highspeed 模式有 1px 透明边框）。 */
  function zuMascotLiftPlace(rec, hr, raise) {
    var st = rec.stage.style, host = rec.host;
    rec.liftRaise = raise;
    var bl = host.clientLeft || 0, bt = host.clientTop || 0;
    var left = (hr.left + bl + ZU_MASCOT_STAGE_INSET) + "px";
    var top = (hr.top + bt - raise - ZU_MASCOT_STAGE_H) + "px";
    var br = host.clientRight || 0;   // clientWidth 不含边框与滚动条；两者相差不超过 8px（细边框）时以它为准，否则回退到外框宽减两侧边框
    var innerW = (typeof host.clientWidth === "number" && host.clientWidth > 0 && Math.abs((hr.width - bl) - host.clientWidth) <= 8)
      ? host.clientWidth
      : (hr.width - bl - br);
    var width = Math.max(0, innerW - ZU_MASCOT_STAGE_INSET * 2) + "px";
    if (st.left !== left) st.left = left;
    if (st.top !== top) st.top = top;
    if (st.width !== width) st.width = width;
  }

  var zuMascotPhysRaf = 0;
  var zuMascotPhysLastTs = 0;
  var zuMascotPhysLastStepTs = 0;   // 上次实际步进的 rAF 时间戳：30 步/秒预算的间隔基准

  // 是否有演员仍在运动（specs/pixel-mascot.md「调度预算与几何缓存」）：flying（抛掷/互跳空中）、
  // floorJump（跨区跳跃）或 thinkingMove（长思考位移）；Pet 3.0 物理另有弹簧拖拽、挤压与
  // 残余速度三种运动态，一并计入——否则 ArmPhys 的静止门会把它们挡在环外。keep 返回语义与其一致：全静止时 StepPhysics 返回 false。
  function zuMascotPhysPending() {
    var pending = false;
    var walk = function (rec) {
      if (pending || !rec || !rec.actors) return;
      for (var i = 0; i < rec.actors.length; i++) {
        var a = rec.actors[i];
        if (a && (a.flying || a.floorJump || a.thinkingMove || (a.dragging && a.springMode) || a.squashAt ||
            Math.abs(a.vx) + Math.abs(a.vy) > 0.05)) { pending = true; return; }
      }
    };
    if (zuMascotStages) zuMascotStages.forEach(walk);
    walk(zuMascotFreeRec);
    walk(zuMascotPreviewRec);
    return pending;
  }

  function zuMascotAnyDragging() {
    var drag = false;
    var walk = function (rec) {
      if (drag || !rec || !rec.actors) return;
      for (var i = 0; i < rec.actors.length; i++) {
        if (rec.actors[i] && rec.actors[i].dragging) { drag = true; return; }
      }
    };
    if (zuMascotStages) zuMascotStages.forEach(walk);
    walk(zuMascotFreeRec);
    walk(zuMascotPreviewRec);
    return drag;
  }

  var zuMascotPhysSeq = 0;   // 稳定 actor ID（碰撞 pair 去重）

  /* 物理/轨迹时钟：perfMs/performance.now 优先，回退 Date.now（夹具可控）。
     轨迹样本必须全程同一时钟，不得与 Date.now 混用（两套纪元会破坏释放窗口过滤）。 */
  function zuMascotPhysNow() {
    if (typeof perfMs === "function") { try { return perfMs(); } catch (ePn) { } }
    if (typeof performance !== "undefined" && performance && typeof performance.now === "function") {
      try { return performance.now(); } catch (ePf) { }
    }
    return Date.now();
  }

  /* physics 配置段（V2）：pc4View 的 interaction 段（interaction.physicsPreset/slingshot/collide/
   * freeThrow/freeGravity，PC4 Beta 换装；V1 physics.* 已废弃）→ 字面量兜底。V2 无 enabled 开关，
   * physicsPreset="off" 视作关闭物理（其余档位恒开）。 */
  function zuMascotPhysCfg() {
    var p = null;
    try {
      if (typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.pc4View === "function") {
        var v = zuPetClient.pc4View();
        if (v && typeof v.interaction === "object" && v.interaction) p = v.interaction;
      }
    } catch (eV) { }
    var preset = p && typeof p.physicsPreset === "string" ? p.physicsPreset : "bouncy";
    return {
      preset: preset,
      enabled: preset !== "off",
      slingshot: !p || p.slingshot !== false,
      collide: !p || p.collide !== false,
      freeThrow: !!p && p.freeThrow === true,
      freeGravity: !!p && p.freeGravity === true
    };
  }

  function zuMascotPhysOn(rec) {
    return !rec || !rec.isPreview;   // 预览只演示姿态：不起弹簧/飞行/碰撞
  }

  /* §1 身份键（interfaces.md §1）：原生 native:g|c|k|d|w|m0|m1|m2（迷你三只 cowboy/shades/wizard 各计 1）、
     第三方 = 库包键原样。物种名不是 petKey（native:glm 过不了两端同款校验正则，主进程会按 invalid 拒绝
     sleep-set）——集成期纠正为唯一映射表；未知物种回空串，调用方按「无身份」处理。 */
  var ZU_MASCOT_PETKEY_NATIVE = { glm: "g", clawd: "c", cat: "k", dragon: "d", whale: "w", cowboy: "m0", shades: "m1", wizard: "m2", minicrab: "m" };
  function zuMascotActorPetKey(actor) {
    if (!actor) return "";
    if (actor.entry && zuMascotIsSpriteEntry(actor.entry)) return String(actor.entry.key || "");
    var pk = Object.prototype.hasOwnProperty.call(ZU_MASCOT_PETKEY_NATIVE, actor.kind) ? ZU_MASCOT_PETKEY_NATIVE[actor.kind] : "";
    return pk ? "native:" + pk : "";
  }

  /* 诊断（合同 §10.2）：__zusageDiag.pet 原地更新；raf 原声明无写点，现在物理 rAF arm=1 / 静止=0，
     physActive=当前动态体数。探针对象缺席（sprite 分片不在场）时跳过，绝不替换引用。 */
  function zuMascotPhysDiag(rafState, activeCount) {
    try {
      if (typeof zuPetDiagEnsure === "function") zuPetDiagEnsure();
      if (typeof window !== "undefined" && window && window.__zusageDiag && window.__zusageDiag.pet) {
        if (rafState === 1 || rafState === 0) window.__zusageDiag.pet.raf = rafState;
        if (typeof activeCount === "number") window.__zusageDiag.pet.physActive = activeCount;
      }
    } catch (eDg) { }
  }

  function zuMascotPc4SleepRecOf(actor) {
    // V2 睡眠投影读取：V2 表里有该 petKey 的记录就按它回答（runtime 是权威，不回读 V1 门面），无记录回 null。
    var pk = typeof zuMascotActorPetKey === "function" ? zuMascotActorPetKey(actor) : "";
    return pk && zuMascotPc4Sleep[pk] ? zuMascotPc4Sleep[pk] : null;
  }

  function zuMascotPhysManualAsleep(actor) {
    // PC4 X06：睡眠状态以 V2 投影为准（manual intent × enter/loop/exit 才算睡着，doze 不钉物理）；
    // V2 表无记录 = 没睡着（V1 门面兜底已删，X14——钩子经 08-bridge 常驻登记，缺席只降级不崩溃）。
    var rec = zuMascotPc4SleepRecOf(actor);
    return !!rec && rec.intent === "manual" && (rec.phase === "enter" || rec.phase === "loop" || rec.phase === "exit");
  }

  /* PC4 Beta V2 API（HANDOFF §2.3 mascotApi 侧）：08-bridge 把本对象注入 ZU_PC4_STAGE.create
   * 与 ZU_PC4_RUNTIME；全部方法零抛错（typeof/try 守卫），缺席依赖按无能力降级。 */
  function zuMascotPc4FindActor(petKey) {
    if (typeof petKey !== "string" || !petKey) return null;
    var found = null;
    var scan = function (rec) {
      if (found || !rec || !rec.actors) return;
      for (var i = 0; i < rec.actors.length; i++) {
        var a = rec.actors[i];
        if (!a || !a.el || a.el.isConnected === false) continue;
        if (zuMascotActorPetKey(a) !== petKey) continue;
        found = { rec: rec, actor: a };
        return;
      }
    };
    scan(zuMascotFreeRec);
    if (!found && zuMascotStages) zuMascotStages.forEach(function (rec) { if (!found) scan(rec); });
    return found;
  }

  function zuMascotPc4StageAnchorOf(petKey) {
    // 气泡锚点（stage 分片消费）：element=角色节点、stage=挂泡容器、x=角色中心（舞台坐标）、
    // y=可见头顶线（舞台坐标）、bottomY=脚底线、headTop=头顶相对盒顶 px（读既有绘制最上行/图集包围盒）。
    var hit = zuMascotPc4FindActor(petKey);
    if (!hit || !hit.rec || !hit.rec.stage) return null;
    var st = hit.rec.stage, el = hit.actor.el;
    var head = zuMascotHeadTop(hit.actor);
    var sr = typeof st.getBoundingClientRect === "function" ? st.getBoundingClientRect() : null;
    var ar = typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null;
    if (!sr || !ar) return { element: el, stage: st, x: 0, y: 0, bottomY: 0, headTop: head, placed: false };
    return {
      element: el, stage: st,
      x: ar.left - sr.left + ar.width / 2,
      y: ar.top - sr.top + head,
      bottomY: ar.bottom - sr.top,
      headTop: head,
      placed: true
    };
  }

  function zuMascotPc4PlayAnim(actorKey, animId) {
    // V2 一次性动画执行：原生宠 resolve 命中 native 姿态 → 复用 extraPose 一次性窗口（级联位在
    // 手动睡眠之下）；sprite 宠走 enterExt/标准行（既有解析链）。
    // 未命中返回 false，由 stage 决定降级（FALLBACK_POSE → 无动画，不空帧）。
    if (typeof actorKey !== "string" || !actorKey || typeof animId !== "string" || !animId) return false;
    var hit = zuMascotPc4FindActor(actorKey);
    if (!hit) return false;
    var a = hit.actor;
    var now = Date.now();
    if (a.entry && zuMascotIsSpriteEntry(a.entry)) {
      var an = a.adapter && a.adapter.animator;
      if (!an) return false;
      var fired = false;
      try {
        if (an.extActions && an.extActions[animId]) fired = !!an.enterExt(animId, now, false);
        else if (typeof zuPetAnim !== "undefined" && zuPetAnim && typeof zuPetAnim.resolve === "function") {
          var r = zuPetAnim.resolve("sprite-v2", actorKey, animId, zuMascotBhvExtInfoOf(a));
          var rn = r && r.type === "sprite" ? r.row : "";
          if (rn && r.ext && an.extActions && an.extActions[rn]) fired = !!an.enterExt(rn, now, false);
          else if (rn && typeof ZU_PET_ROWS === "object" && ZU_PET_ROWS[rn]) { an.enter(rn, now, true); fired = true; }
        }
      } catch (eA) { }
      return fired;
    }
    var pose = "";
    try {
      if (typeof zuPetAnim !== "undefined" && zuPetAnim && typeof zuPetAnim.resolve === "function") {
        var r2 = zuPetAnim.resolve("native", actorKey, animId, null);
        if (r2 && r2.type === "native" && r2.pose) pose = r2.pose;
      }
    } catch (eR) { }
    if (!pose) return false;
    a.extraPose = pose;
    a.extraUntil = now + 2600;
    return true;
  }

  function zuMascotPc4ListActors() {
    // roster 上报视图：[{petKey, visible, generation}]；visible=节点在文档且舞台未被 polite/lift 隐藏。
    var out = [];
    var walk = function (rec) {
      if (!rec || !rec.actors || !rec.stage) return;
      var hiddenStage = !!(rec.stage.getAttribute && rec.stage.getAttribute("data-polite") === "hide");
      for (var i = 0; i < rec.actors.length; i++) {
        var a = rec.actors[i];
        if (!a || !a.el) continue;
        var pk = zuMascotActorPetKey(a);
        if (!pk) continue;
        out.push({
          petKey: pk,
          visible: a.el.isConnected !== false && !hiddenStage && !rec.liftHidden,
          generation: String(MY_GEN)
        });
      }
    };
    walk(zuMascotFreeRec);
    if (zuMascotStages) zuMascotStages.forEach(walk);
    return out;
  }

  var ZU_MASCOT_PC4_API = {
    // V2 runtime → mascot：睡眠相位投影（事件词表 sleep.phase 的落地端）。非法 phase 忽略。
    setSleepPhase: function (petKey, phase) {
      if (typeof petKey !== "string" || !petKey) return;
      if (typeof phase !== "string" || ZU_MASCOT_PC4_SLP_PHASES.indexOf(phase) < 0) return;
      var rec = zuMascotPc4Sleep[petKey];
      if (!rec) rec = zuMascotPc4Sleep[petKey] = { intent: "auto", phase: "awake" };
      rec.phase = phase;
    },
    // 调试/门禁读取：返回副本，绝不外借内部引用。
    getSleepState: function (petKey) {
      var rec = typeof petKey === "string" ? zuMascotPc4Sleep[petKey] : null;
      return rec ? { intent: rec.intent, phase: rec.phase } : { intent: "auto", phase: "awake" };
    },
    // mascot → V2 runtime：菜单/键盘/拖拽显式睡眠意图（拖拽唤醒带 source 标注；纯 hover 不经此）。
    // 乐观本地投影恒做（V2 渲染投影自洽）；转发走 08-bridge 登记的 V2 钩子（唯一转发路径，X14——
    // V1 setSleep 兜底已删；钩子缺 = 只缺引擎侧记账，不崩溃）。
    requestSleepIntent: function (petKey, intent, on, source) {
      if (typeof petKey !== "string" || !petKey) return;
      var manual = intent === "manual";
      var on0 = on === true;
      var rec = zuMascotPc4Sleep[petKey];
      if (!rec) rec = zuMascotPc4Sleep[petKey] = { intent: "auto", phase: "awake" };
      rec.intent = manual ? "manual" : "auto";
      if (manual && on0 && (rec.phase === "awake" || rec.phase === "doze")) { rec.phase = "enter"; rec.exitSince = undefined; }
      else if (manual && !on0 && (rec.phase === "enter" || rec.phase === "loop" || rec.phase === "exit")) { rec.phase = "exit"; rec.exitSince = Date.now(); }
      else if (!manual && !on0 && rec.phase === "doze") rec.phase = "awake";
      if (typeof zuMascotSleepIntentHook === "function") {
        try { zuMascotSleepIntentHook(petKey, manual ? "manual" : "auto", on0, typeof source === "string" ? source : ""); } catch (eH) { }
      }
    },
    // 08-bridge 登记/注销 V2 通道（requestSleepIntent 的转发钩子）。
    setSleepIntentHook: function (fn) { zuMascotSleepIntentHook = typeof fn === "function" ? fn : null; },
    // runtime.start({pump})：注册 V2 总拍（宿主 100ms 拍内驱动，应用级唯一行为排期拍）。
    /* setPump 返回退订 off（runtime attachPump 认 off 才算泵挂上；换代重挂时旧 off 只清自己的 fn）。 */
    setPump: function (fn) {
      zuMascotPc4Pump = typeof fn === "function" ? fn : null;
      return function () {
        if (zuMascotPc4Pump === fn) zuMascotPc4Pump = null;
      };
    },
    // 气泡锚点（stage 分片消费）：{element, stage, x, y, bottomY, headTop, placed} 或 null。
    getStageAnchor: function (petKey) { return zuMascotPc4StageAnchorOf(petKey); },
    // roster：演员集视图 [{petKey, visible, generation}]（08-bridge 钩子已有变化上报，这里是数据源）。
    listActors: function () { return zuMascotPc4ListActors(); },
    // V2 一次性动画执行：语义 id 走既有素材映射，未命中 false（stage 侧降级）。
    playAnim: function (actorKey, reqId, animId) { return zuMascotPc4PlayAnim(actorKey, animId); }
  };

  /* ---------- PC4 事实气泡（X14：V1 门面 zuPetBhv.say 的替代通道） ----------
   * 菜单/额度的中性事实短句最小直绘：复用 stage（05-pet-companion-stage）的 DOM 形态与 Token
   * 包装（zu-pc4-bubble / flavor 行、textContent 纪律、pointer-events:none），每 petKey 至多
   * 一颗、同键顶替；零定时器——到期摘除与角色下场回收挂宿主既有 100ms 总拍（zuMascotFactSweep）。
   * 不进 V2 冷却/租约（D2 真实类别独立），不推 recent ring，无 role=status（装饰短句不进 live region）。 */
  var ZU_MASCOT_FACT_CSS = "position:absolute;z-index:40;max-width:260px;padding:5px 9px;" +
    "border-radius:var(--zu-ui-r-md,var(--radius-md,.375rem));" +
    "background:var(--zu-ui-c-tooltip-bg,var(--color-tooltip,#1a1d24));" +
    "color:var(--zu-ui-c-tooltip-text,var(--color-tooltip-foreground,#fafafa));" +
    "border:1px solid var(--zu-ui-c-border,var(--color-border,#ffffff1a));" +
    "box-shadow:var(--zu-ui-sh-popover);" +
    "font-size:var(--zu-ui-fs-caption,var(--text-ui-caption,calc(var(--ui-font-size,14px) - 1px)));" +
    "line-height:1.45;word-break:break-word;overflow-wrap:anywhere;" +
    "pointer-events:none;white-space:pre-line;opacity:1";
  var ZU_MASCOT_FACT_FLAVOR_CSS = "overflow:hidden;text-overflow:ellipsis;opacity:0.85";

  function zuMascotFactPlace(anchor, el) {
    // 与 stage.placeBubble 同口径：头顶上方 6px、舞台内夹紧、视口放不下下翻。量测失败按舞台左上兜底。
    var st = anchor.stage;
    var sr = typeof st.getBoundingClientRect === "function" ? st.getBoundingClientRect() : null;
    if (!sr) { el.style.left = "4px"; el.style.top = "4px"; return; }
    var bw = el.offsetWidth || 160, bh = el.offsetHeight || 36;
    var head = typeof anchor.headTop === "number" && isFinite(anchor.headTop) && anchor.headTop > 0 ? anchor.headTop : 0;
    var vy = sr.top + anchor.y - bh - 6;
    var top = vy < 8 ? anchor.bottomY + 6 : anchor.y - bh - 6;
    var left = anchor.x - bw / 2;
    if (left < 4) left = 4;
    if (left + bw > sr.width - 4) left = Math.max(4, sr.width - bw - 4);
    el.style.left = Math.round(left) + "px";
    el.style.top = Math.round(top) + "px";
  }

  function zuMascotPc4FactSay(petKey, text, ttlMs) {
    if (typeof petKey !== "string" || !petKey || typeof text !== "string" || !text) return false;
    if (typeof document === "undefined") return false;
    var anchor = zuMascotPc4StageAnchorOf(petKey);
    if (!anchor || !anchor.stage || !anchor.element) return false;
    var prev = zuMascotFact[petKey];
    if (prev && prev.el && prev.el.parentNode) { try { prev.el.parentNode.removeChild(prev.el); } catch (e0) { } }
    var el = null;
    try {
      el = document.createElement("div");
      el.className = "zu-pc4-bubble";
      el.setAttribute("role", "status");
      el.style.cssText = ZU_MASCOT_FACT_CSS;
      var flavor = document.createElement("div");
      flavor.className = "zu-pc4-bubble-flavor";
      flavor.style.cssText = ZU_MASCOT_FACT_FLAVOR_CSS;
      flavor.textContent = text;   // 事实短句永不进 HTML 解析
      el.title = text;
      el.appendChild(flavor);
      anchor.stage.appendChild(el);
    } catch (e1) { return false; }
    var ttl = typeof ttlMs === "number" && isFinite(ttlMs) && ttlMs > 0 ? ttlMs : 6000;
    zuMascotFact[petKey] = { el: el, until: Date.now() + ttl, stage: anchor.stage };
    zuMascotFactPlace(anchor, el);
    return true;
  }

  /* exit 里程碑自推进（渲染端本地；引擎仍是权威，setSleepPhase 到达即覆盖）：手动唤醒的 exit 段
   * 是短暂过渡（与 wakeUntil 960ms 同窗口），无 runtime 里程碑上报时也不把宠物永远钉在睡着。 */
  function zuMascotSleepSweep(now) {
    var keys = Object.keys(zuMascotPc4Sleep);
    for (var i = 0; i < keys.length; i++) {
      var rec = zuMascotPc4Sleep[keys[i]];
      if (rec && rec.intent === "manual" && rec.phase === "exit" &&
          typeof rec.exitSince === "number" && now - rec.exitSince >= 1000) rec.phase = "awake";
    }
  }

  function zuMascotFactSweep(now) {
    var keys = Object.keys(zuMascotFact);
    for (var i = 0; i < keys.length; i++) {
      var f = zuMascotFact[keys[i]];
      var gone = !f || !f.el || !f.el.parentNode || (f.stage && !f.stage.isConnected);
      if (!gone && typeof now === "number" && isFinite(now) && now >= f.until) gone = true;
      if (gone) {
        if (f && f.el && f.el.parentNode) { try { f.el.parentNode.removeChild(f.el); } catch (e2) { } }
        delete zuMascotFact[keys[i]];
      } else {
        var fa = zuMascotPc4StageAnchorOf(keys[i]);
        if (fa && fa.stage === f.stage) zuMascotFactPlace(fa, f.el);
      }
    }
  }

  /* ---------- Pet 3.0 睡眠投影辅助（PC4：V2 权威在 runtime，这里只读渲染投影表） ---------- */

  function zuMascotBhvSleepStateOf(actor) {
    // 手动睡眠相位（enter/loop/exit/awake）：唯一权威是 V2 投影表（X06/X14——V1 门面兜底已删）；
    // 无记录按 awake，绝不把 actor.asleep 混进来。doze 无专属姿态，按 awake 渲染。
    var rec = zuMascotPc4SleepRecOf(actor);
    return rec && (rec.phase === "enter" || rec.phase === "loop" || rec.phase === "exit") ? rec.phase : "awake";
  }

  function zuMascotBhvSleepPoseOf(actor, phase) {
    // 睡姿视觉（PC4 V2）：原生六宠走 zuPetAnim.sleepPose 三套三段（default/crouch/prone）；
    // 配置读 pc4View 的 pets.<key>.sleepPose（inherit 回退 sleep.defaultPose），random 按键稳定散列二选一；
    // 视图缺席回落 sleeping/waking（§3 的回落路径）。
    var setId = "default";
    try {
      var view = (typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.pc4View === "function") ? zuPetClient.pc4View() : null;
      var pk = (typeof zuMascotActorPetKey === "function" && actor) ? zuMascotActorPetKey(actor) : "";
      var per = view && view.pets && Object.prototype.hasOwnProperty.call(view.pets, pk) ? view.pets[pk] : null;
      var perPose = per && typeof per.sleepPose === "string" ? per.sleepPose : "inherit";
      if (perPose === "crouch" || perPose === "prone") setId = perPose;
      else {
        var dflt = view && view.sleep && typeof view.sleep.defaultPose === "string" ? view.sleep.defaultPose : "random";
        if (dflt === "crouch" || dflt === "prone") setId = dflt;
        else if (dflt === "random" && pk) {
          var hsh = 0;
          for (var i = 0; i < pk.length; i++) hsh = (hsh * 31 + pk.charCodeAt(i)) >>> 0;
          setId = (hsh & 1) ? "crouch" : "prone";
        }
      }
    } catch (eCs) { }
    if (typeof zuPetAnim !== "undefined" && zuPetAnim && typeof zuPetAnim.sleepPose === "function") {
      try {
        var nm = zuPetAnim.sleepPose(setId, phase);
        if (nm) return nm;
      } catch (eSp) { }
    }
    return phase === "end" ? "waking" : "sleeping";
  }

  /* 该宠物的受信扩展能力信息（H 运行时 pet-lib-anim-list 的 TTL 缓存；spec §3.3 的 caps 形态）：
   * 智谱娘等扩展包的 work/balance/sleep 语义动作要经它才解析得到专属动作 id——不带 info 一律按「无扩展」
   * 判成静态/通用行（集成期实证：23 个专属动作此前只有睡姿段名义可达，实际连睡姿也对不上 id）。 */
  function zuMascotBhvExtInfoOf(actor) {
    try {
      if (typeof zuPetAnimRtExtFor !== "function" || typeof zuMascotActorPetKey !== "function") return null;
      var pk = zuMascotActorPetKey(actor);
      var ext = pk ? zuPetAnimRtExtFor(pk) : null;
      return ext && typeof ext === "object" ? { extensions: [ext] } : null;
    } catch (eEi) { return null; }
  }

  function zuMascotBhvSpriteSleep(rec, actor, now) {
    // 手动睡眠视觉（§3 sprite 侧）：优先 H 扩展睡姿（同名动作 enterExt，loop 循环/end 一次），
    // 无扩展钉静态 idle；醒来归还 animator 状态机。
    var asleep = zuMascotPhysManualAsleep(actor);
    var an = actor.adapter ? actor.adapter.animator : null;
    if (asleep && an) {
      var ph = zuMascotBhvSleepStateOf(actor);
      var poseName = zuMascotBhvSleepPoseOf(actor, ph === "exit" ? "end" : (ph === "enter" ? "start" : "loop"));
      /* 姿态名是原生睡姿名（sleepCrouchStart 等）；扩展动作 id 是 sleep-crouch-start 这类——经 animations.sleep 映射 */
      var extId = null;
      if (poseName && typeof zuPetAnim !== "undefined" && zuPetAnim && typeof zuPetAnim.extActionFor === "function") {
        try { extId = zuPetAnim.extActionFor(zuMascotActorPetKey(actor), poseName, zuMascotBhvExtInfoOf(actor)); } catch (eEa) { extId = null; }
      }
      if (!(extId && an.extActions && an.extActions[extId])) extId = an.extActions && poseName && an.extActions[poseName] ? poseName : null;   // 无映射信息：姿态名直接当动作 id
      if (extId) {
        if (actor.bhvSleepExt !== extId) {
          try {
            if (an.enterExt(extId, now, ph !== "exit")) { actor.bhvSleepExt = extId; actor.bhvSleepStatic = true; }
          } catch (eEx) { }
        }
        return;
      }
      if (!actor.bhvSleepStatic) {
        try { an.enter("idle", now); } catch (eId) { }
        actor.bhvSleepStatic = true;
      }
      return;
    }
    if (!asleep && (actor.bhvSleepStatic || actor.bhvSleepExt)) {
      actor.bhvSleepStatic = false;
      actor.bhvSleepExt = "";
    }
  }

  function zuMascotMenuYieldRestore(rec, actor) {
    // 菜单关闭还原（§5）：该次打开让出的行为门与让位标记即时归还。按打开实例的 rec/actor 还原，
    // 不依赖全局引用仍指向它（单例替换时新菜单已就位，旧实例的 onClose 仍要还原旧 rec）。
    if (!rec) return;
    rec.menuYield = false;   // V1 zuPetBhv.menuOpen 行为门已随 V1 分片删除（X14）；让位标记本侧归还
    if (zuMascotMenuRec === rec) zuMascotMenuRec = null;
    if (zuMascotMenuActor === actor) zuMascotMenuActor = null;
  }

  function zuMascotMenuYieldSync() {
    // 菜单让位对账（§5）兜底：正常关闭已由 onClose 钩子即时还原；菜单门面缺席、打开失败或钩子抛错时，
    // 这里每拍核对 isOpen()，菜单已关则还原 menuOpen(false) 与残留的 rec.menuYield。
    if (typeof zuPetMenu !== "undefined" && zuPetMenu && typeof zuPetMenu.isOpen === "function") {
      var open = false;
      try { open = !!zuPetMenu.isOpen(); } catch (eIo) { }
      if (open) return;
    }
    var sweep = function (rec) { if (rec && rec.menuYield) rec.menuYield = false; };
    if (zuMascotStages) zuMascotStages.forEach(sweep);
    sweep(zuMascotFreeRec);
    zuMascotMenuRec = null;
    zuMascotMenuActor = null;
  }

  function zuMascotBhvExitActor(rec, actor) {
    // 「下场」（B14/G03）：走既有阵容关闭链，不混同睡觉——原生改 mascotRoster 后走 master/mode 派生、
    // persist、SyncEnabled（与 09 阵容卡同一条持久化路径，不新造持久化）；第三方走 petLibToggleKey（同一
    // CAS/上限/在途防护链）。迷你三只一组由菜单项禁用承载，不进本函数。
    if (!actor || rec.isPreview) return;
    if (actor.entry && zuMascotIsSpriteEntry(actor.entry)) {
      if (typeof petLibToggleKey === "function") { try { petLibToggleKey(actor.entry.key); } catch (eTe) { } }
      return;
    }
    var rk = Object.prototype.hasOwnProperty.call(ZU_MASCOT_PETKEY_NATIVE, actor.kind) ? ZU_MASCOT_PETKEY_NATIVE[actor.kind] : "";
    if (rk !== "g" && rk !== "c" && rk !== "k" && rk !== "d" && rk !== "w") return;
    if (typeof state !== "object" || !state) return;
    if (!state.mascotRoster) state.mascotRoster = { c: 1, k: 1, d: 1, w: 1, m: 1 };
    state.mascotRoster[rk] = 0;
    state.mascotEnabled = (typeof zuMascotMasterOf === "function" && zuMascotMasterOf()) ? 1 : 0;
    var mr1 = state.mascotRoster;
    /* 与 09 阵容卡同一推导式（specs/pet-library.md §5.1 master 唯一派生入口） */
    state.mascotMode = !state.mascotEnabled ? "off" : (mr1.g && mr1.c && mr1.k && mr1.d && mr1.w && mr1.m) ? "five_crabs" : mr1.g ? "custom" : (mr1.c && mr1.k && mr1.d && mr1.w && mr1.m) ? "quad_crabs" : (mr1.c && mr1.k && mr1.d && mr1.w && !mr1.m) ? "quad" : (mr1.c && mr1.k && !mr1.d && !mr1.w && !mr1.m) ? "duo" : "custom";
    if (typeof persist === "function") { try { persist(); } catch (ePe) { } }
    if (typeof zuMascotSyncEnabled === "function") zuMascotSyncEnabled();
  }

  function zuMascotSquashStart(actor, impactPxPerSec, preset, now) {
    var sq = zuPetPhysSquashFor(impactPxPerSec, preset);
    if (!sq || sq.amount <= 0) return;
    actor.squashAt = now;
    actor.squashAmp = sq.amount;
    actor.squashDur = sq.durationMs;
    actor.impactSpeed = impactPxPerSec;
    try { actor.el.style.transformOrigin = "50% 100%"; } catch (eTo) { }   // 脚底 origin（§8）
  }

  /* 弹弓拉线与预测点：只 sling 活跃期间存在于舞台内；样式只用 currentColor/opacity/几何内联值，
     不引入新颜色/字号/层级字面量；pointer-events:none；插到舞台头部自然垫在 actor 下层，不写 z-index。 */
  function zuMascotSlingUiEnsure(actor, stage) {
    if (actor.slingUi || typeof document === "undefined" || !document.createElement) return;
    var line = document.createElement("div");
    line.className = "zu-pet3-sling-line";
    line.style.position = "absolute";
    line.style.height = "2px";
    line.style.width = "0px";
    line.style.transformOrigin = "0 50%";
    line.style.background = "currentColor";
    line.style.opacity = "0.45";
    line.style.pointerEvents = "none";
    line.style.display = "none";
    var dots = [];
    for (var i = 0; i < 12; i++) {
      var d = document.createElement("div");
      d.className = "zu-pet3-sling-dot";
      d.style.position = "absolute";
      d.style.width = "4px";
      d.style.height = "4px";
      d.style.borderRadius = "2px";
      d.style.background = "currentColor";
      d.style.opacity = String(Math.max(0.1, 0.35 - i * 0.02));
      d.style.pointerEvents = "none";
      d.style.display = "none";
      dots.push(d);
    }
    if (stage) {
      try {
        var first = stage.firstChild;
        if (first && stage.insertBefore) stage.insertBefore(line, first);
        else stage.appendChild(line);
        for (var j = 0; j < dots.length; j++) {
          var f2 = stage.firstChild;
          if (f2 && stage.insertBefore) stage.insertBefore(dots[j], f2);
          else stage.appendChild(dots[j]);
        }
      } catch (eAp) { }
    }
    actor.slingUi = { line: line, dots: dots };
  }

  function zuMascotSlingUiRemove(actor) {
    var ui = actor && actor.slingUi;
    if (!ui) return;
    var els = [ui.line].concat(ui.dots || []);
    for (var i = 0; i < els.length; i++) {
      try { if (els[i] && els[i].parentNode && els[i].parentNode.removeChild) els[i].parentNode.removeChild(els[i]); } catch (eRm) { }
    }
    actor.slingUi = null;
  }

  function zuMascotSlingUiUpdate(rec, actor, stage, preset) {
    var ui = actor && actor.slingUi, anchor = actor && actor.slingAnchor;
    if (!ui || !anchor) { if (actor) zuMascotSlingUiRemove(actor); return; }
    var cx = actor.x + actor.w / 2, cy = actor.y + (actor.boxH || 56) / 2;
    var px = cx - anchor.x, py = cy - anchor.y;
    var dist = Math.hypot(px, py);
    try {
      ui.line.style.left = anchor.x + "px";
      ui.line.style.top = anchor.y + "px";
      ui.line.style.width = dist + "px";
      ui.line.style.transform = "rotate(" + (Math.atan2(py, px) * 180 / Math.PI) + "deg)";
      ui.line.style.display = dist > 2 ? "block" : "none";
    } catch (eL) { }
    // 预测点用与飞行完全相同的积分常量（px/tick、重力 0.62、预设恢复系数），不误导方向（§6）
    var pw = zuPetPhysSlingPower(anchor, { x: cx, y: cy }, actor.w, preset);
    var simX = cx, simY = cy, vx = pw.vx * 16.6 / 1000, vy = pw.vy * 16.6 / 1000;
    var maxX = Math.max(40, (stage && stage.clientWidth || 240) - actor.w);
    var floor = zuMascotGroundY(rec, actor, Math.max(0, Math.min(maxX, cx - actor.w / 2)));
    for (var i = 0; i < ui.dots.length; i++) {
      for (var s = 0; s < 2; s++) {   // 每点 40ms≈2.4 tick，半步拆分子步防跳过地面
        var half = 1.2;
        simX += vx * half; simY += vy * half; vy += 0.62 * half;
        if (simX < 0) { simX = 0; vx = Math.abs(vx) * preset.restitution; }
        else if (simX > maxX - actor.w) { simX = maxX - actor.w; vx = -Math.abs(vx) * preset.restitution; }
      }
      if (simY >= floor) { simY = floor; vy = 0; vx = 0; }
      try {
        ui.dots[i].style.display = "block";
        ui.dots[i].style.left = (simX - 2) + "px";
        ui.dots[i].style.top = (simY - 2) + "px";
      } catch (eD) { }
    }
  }

  function zuMascotStartFlight(rec, actor, vxTick, vyTick, now, isFreeThrow) {
    actor.flying = true;
    actor.vx = vxTick;
    actor.vy = vyTick;
    actor.flightStart = now;
    actor.flightSave = !!isFreeThrow;
    actor.flightQuietMs = 0;
    actor.svx = 0; actor.svy = 0;
    actor.stackedOn = null;
    actor.el.style.transition = "none";
    actor.el.style.zIndex = "30";
    zuMascotArmPhys();
  }

  /* 安全落定：取消（不落盘）与寿命到点共用；free 落定在取消时不同步 fx/fy、不保存。 */
  function zuMascotSettleFlight(rec, actor, cancelled) {
    var now = Date.now();
    actor.flying = false;
    actor.vx = 0; actor.vy = 0; actor.rot = 0;
    actor.flightStart = 0;
    actor.flightQuietMs = 0;
    if (actor.placement === "free") {
      var fb = zuMascotFreeBounds(rec, actor);
      var cb = zuPetPhysClampRegion({ x: actor.x, y: actor.y, w: actor.w, h: actor.boxH || 56, vx: 0, vy: 0 },
        { x0: fb.x0, y0: fb.y0, x1: fb.x1, y1: fb.y1 });
      actor.x = Math.round(cb.x);
      actor.y = Math.round(cb.y);
      if (!cancelled) {
        var bw = Math.max(1, fb.x1 - fb.x0), bh = Math.max(1, fb.y1 - fb.y0);
        actor.fx = (actor.x - fb.x0) / bw;
        actor.fy = (actor.y - fb.y0) / bh;
        if (actor.flightSave) zuMascotFreeSave(rec, actor);
      }
    } else {
      actor.y = zuMascotGroundY(rec, actor);
      if (actor.userPlaced) actor.homeX = actor.x;
    }
    actor.flightSave = false;
    actor.squashUntil = now + 450;
    actor.el.style.transition = "transform 220ms cubic-bezier(.3,0,.7,1)";
    actor.el.style.transform = "translate3d(" + Math.round(actor.x) + "px," + Math.round(actor.y) + "px,0)";
  }

  function zuMascotFreeSpaceOk(rec, actor) {
    var fb = zuMascotFreeBounds(rec, actor);
    return (fb.x1 - fb.x0) >= actor.w * 1.5 && (fb.y1 - fb.y0) >= (actor.boxH || 56) * 1.5;
  }

  function zuMascotPhysDynamicCount(rec) {
    var n = 0;
    if (!rec || !rec.actors) return 0;
    for (var i = 0; i < rec.actors.length; i++) {
      var a = rec.actors[i];
      if (a && (a.flying || (a.dragging && a.springMode) || a.squashAt || Math.abs(a.vx) + Math.abs(a.vy) > 0.05)) n++;
    }
    return n;
  }

  function zuMascotStageW(rec) {
    var g = rec && rec.geo;
    if (g && !g.dirty && g.stageW != null) return g.stageW;
    return (rec && rec.stage && rec.stage.clientWidth) || 320;   // 缓存失效/缺失时现读（下一次 AdjustStage 重缓存）
  }

  function zuMascotStepPhysics(actors, stageW, now, dtScale, rec) {
    var maxStage = Math.max(60, (stageW || 320) - 36);
    var sc = dtScale || 1;
    var dtSec = sc * 16.6 / 1000;
    var keep = false, reduced, cfg, preset;
    for (var i = 0; i < actors.length; i++) {
      var a = actors[i];
      if (!a) continue;
      var move = a.thinkingMove;
      if (move) {
        if (reduced === undefined) reduced = zuMascotReducedMotion();
        var progressMove = (now - move.start) / move.duration;
        var canMove = !reduced && (!move.dx || zuMascotThinkingWalkFits(rec, a, move.dx, stageW));
        if (!canMove || progressMove < 0 || progressMove >= 1) {
          zuMascotStopThinkingMove(a);
          if (canMove && !move.dx && progressMove >= 1 && progressMove < 1.5) a.squashUntil = now + 160;
        } else {
          move.x = Math.round(move.dx * (1 - Math.abs(2 * progressMove - 1)));
          move.y = move.dx ? 0 : -Math.round(48 * progressMove * (1 - progressMove));
          a.el.style.translate = move.x + "px " + move.y + "px";
          keep = true;
        }
      }
      if (a.dragging && a.springMode && !a.flying) {
        // 弹簧拖拽：transform 单点写（§1）；目标越远收敛越快，跟手不抖
        if (cfg === undefined) cfg = zuMascotPhysCfg();
        if (cfg.enabled !== false && zuMascotPhysOn(rec)) {
          if (preset === undefined) preset = zuPetPhysPreset(cfg.preset);
          var springB = { x: a.x, y: a.y, vx: a.svx || 0, vy: a.svy || 0 };
          zuPetPhysStepSpring(springB, a.springTX, a.springTY, preset, dtSec);
          a.x = springB.x;
          a.y = springB.y;
          a.svx = springB.vx;
          a.svy = springB.vy;
          a.el.style.transform = "translate3d(" + Math.round(a.x) + "px," + Math.round(a.y) + "px,0)";
          keep = true;
          continue;
        }
        a.springMode = false;
      }
      if (!a.flying) continue;
      var jump = a.floorJump;
      if (jump) {
        if (reduced === undefined) reduced = zuMascotReducedMotion();
        var progress = reduced ? 1 : Math.max(0, Math.min(1, (now - jump.started) / 340));
        var rising = jump.toY === 0;
        // 上台先升高，下台先越过边缘，移动过程中也避开按钮。
        var across = rising ? Math.max(0, 2 * progress - 1) : Math.min(1, 2 * progress);
        var apex = Math.min(jump.fromY, -9);
        a.x = jump.fromX + (jump.toX - jump.fromX) * across;
        if (progress < 0.5) {
          var ascent = 1 - 2 * progress;
          a.y = apex + (jump.fromY - apex) * ascent * ascent;
        } else {
          var descent = 2 * progress - 1;
          a.y = apex + (jump.toY - apex) * descent * descent;
        }
        a.el.style.transform = "translate3d(" + Math.round(a.x) + "px," + Math.round(a.y) + "px,0)";
        if (progress === 1) {
          a.floorJump = null;
          a.flying = false;
          a.squashUntil = now + 180;
        } else {
          keep = true;
        }
        continue;
      }
      if (cfg === undefined) cfg = zuMascotPhysCfg();
      if (preset === undefined) preset = zuPetPhysPreset(cfg.preset);
      if (!a.flightStart) a.flightStart = now;
      if (now - a.flightStart > 3000) {
        // 飞行寿命上限（§3）：到点强制安全落定
        zuMascotSettleFlight(rec, a, false);
        keep = true;
        continue;
      }
      if (a.placement === "free") {
        // free 有界飞行（§9）：窗口安全区、输入矩形沿安全轴推开；freeGravity 默认关=惯性滑行衰减
        keep = true;
        var fb = zuMascotFreeBounds(rec, a);
        var boxH = a.boxH || 56;
        var grav = cfg.freeGravity === true ? 0.62 : 0;
        var travelF = Math.hypot(a.vx, a.vy) * sc;
        var nF = Math.min(8, Math.max(1, Math.ceil(travelF / 12)));
        var reg = { x0: fb.x0, y0: fb.y0, x1: Math.max(fb.x0, fb.x1), y1: Math.max(fb.y0, fb.y1) };
        var landedTower = false;
        for (var sf = 0; sf < nF; sf++) {
          var subF = sc / nF;
          a.x += a.vx * subF;
          a.y += a.vy * subF;
          a.vy += grav * subF;
          if (grav === 0) { a.vx *= (1 - 0.04 * subF); a.vy *= (1 - 0.04 * subF); }
          var cbF = zuPetPhysClampRegion({ x: a.x, y: a.y, w: a.w, h: boxH, vx: a.vx, vy: a.vy, bounce: preset.restitution }, reg);
          a.x = cbF.x; a.y = cbF.y; a.vx = cbF.vx; a.vy = cbF.vy;
          if (fb.hr && fb.hr.width > 0 && a.y + boxH > fb.hr.top && a.y < fb.hr.bottom && a.x + a.w > fb.hr.left && a.x < fb.hr.right) {
            // 与活动输入卡相交：优先上移到卡顶之上，放不下贴卡底；法向速度置零防抖（§9）
            if (fb.hr.top - boxH >= reg.y0) { a.y = fb.hr.top - boxH; if (a.vy > 0) a.vy = 0; }
            else { a.y = Math.min(reg.y1, fb.hr.bottom); if (a.vy < 0) a.vy = 0; }
          }
          if (a.vy > 0 && rec.actors.length > 1) {
            // v670 下落途中找塔：与 composer 同口径（下落且到达塔顶落点即叠上）；上塔不落盘
            var tf = zuMascotFindStackTarget(rec.actors, a, rec);
            if (tf && a.y >= tf.y - zuMascotStepH(tf, a)) {
              var impactF = Math.abs(a.vy) * (1000 / 16.6);
              a.flying = false;
              a.vx = 0; a.vy = 0; a.rot = 0;
              a.flightStart = 0; a.flightQuietMs = 0;
              a.flightSave = false;
              zuMascotStopThinkingMove(tf);
              a.stackedOn = tf;
              a.x = Math.max(reg.x0, Math.min(reg.x1, Math.round(tf.x + (tf.w - a.w) / 2)));
              a.y = tf.y - zuMascotStepH(tf, a);
              a.squashUntil = now + 450;
              zuMascotSquashStart(a, impactF, preset, now);
              a.el.style.transition = "transform 120ms cubic-bezier(.3,0,.7,1)";
              a.el.style.transform = "translate3d(" + a.x + "px," + a.y + "px,0)";
              landedTower = true;
              break;
            }
          }
        }
        if (landedTower) continue;
        /* SnowTale parachute: a fast fall with enough clearance opens a
         * parachute and caps descent near 72 px/s. The sink owns the exact
         * thresholds; we only apply the resulting vertical cap. */
        var speedPx = Math.hypot(a.vx, a.vy) * (1000 / 16.6);
        if (speedPx < 25) a.flightQuietMs = (a.flightQuietMs || 0) + sc * 16.6;
        else a.flightQuietMs = 0;
        var hitWall = cbF.hit && cbF.hit.length && speedPx < 60;
        if (hitWall || a.flightQuietMs >= 300) {
          a.squashUntil = now + 260;
          zuMascotSettleFlight(rec, a, false);
          continue;
        }
        a.rot = Math.max(-24, Math.min(24, Math.round(a.vx * 1.4)));
        a.el.style.transform = a.rot
          ? "translate3d(" + Math.round(a.x) + "px," + Math.round(a.y) + "px,0) rotate(" + a.rot + "deg)"
          : "translate3d(" + Math.round(a.x) + "px," + Math.round(a.y) + "px,0)";
        continue;
      }
      // composer 飞行：旧积分常量原样迁移（重力 0.62 px/tick²），子步防高速跳过叠塔检测窗（§1）
      var travel = Math.hypot(a.vx, a.vy) * sc;
      var n = Math.min(8, Math.max(1, Math.ceil(travel / 12)));
      var landed = false;
      for (var s2 = 0; s2 < n; s2++) {
        var sub = sc / n;
        a.x += a.vx * sub;
        a.y += a.vy * sub;
        a.vy += 0.62 * sub;
        if (a.x <= 0) { a.x = 0; a.vx = Math.abs(a.vx) * preset.restitution; }
        else if (a.x >= maxStage - a.w) { a.x = maxStage - a.w; a.vx = -Math.abs(a.vx) * preset.restitution; }
        var target = a.vy > 0 ? zuMascotFindStackTarget(actors, a, rec) : null;
        var landY = target ? (target.y - zuMascotStepH(target, a)) : zuMascotGroundY(rec, a);
        if (a.y >= landY) {
          var impactPx = Math.abs(a.vy) * (1000 / 16.6);
          a.flying = false;
          a.vx = 0; a.vy = 0; a.rot = 0;
          a.flightStart = 0;
          if (target) {
            zuMascotStopThinkingMove(target);
            a.stackedOn = target;
            a.x = Math.max(0, Math.min(maxStage - a.w, Math.round(target.x + (target.w - a.w) / 2)));
          }
          a.y = landY;
          if (a.userPlaced) a.homeX = a.x;
          a.squashUntil = now + 450;
          zuMascotSquashStart(a, impactPx, preset, now);
          a.el.style.transition = "transform 120ms cubic-bezier(.3,0,.7,1)";
          a.el.style.transform = "translate3d(" + Math.round(a.x) + "px," + a.y + "px,0)";
          landed = true;
          break;
        }
      }
      if (!landed) {
        keep = true;
        a.rot = Math.max(-24, Math.min(24, Math.round(a.vx * 1.4)));
        a.el.style.transform = a.rot
          ? "translate3d(" + Math.round(a.x) + "px," + Math.round(a.y) + "px,0) rotate(" + a.rot + "deg)"
          : "translate3d(" + Math.round(a.x) + "px," + Math.round(a.y) + "px,0)";
      }
    }
    // ---------- 互撞（§7）：broad phase 无 active 动态体不扫；预览/关开关跳过 ----------
    if (cfg === undefined) cfg = zuMascotPhysCfg();
    var collideOk = !!rec && !rec.isPreview && cfg.collide !== false && actors.length >= 2 && actors.length <= 16;
    if (collideOk) {
      var dyn = false;
      for (var ci = 0; ci < actors.length; ci++) {
        var ca = actors[ci];
        if (ca && (ca.flying || Math.abs(ca.vx) + Math.abs(ca.vy) > 0.05)) { dyn = true; break; }
      }
      if (dyn) {
        if (reduced === undefined) reduced = zuMascotReducedMotion();
        if (preset === undefined) preset = zuPetPhysPreset(cfg.preset);
        if (!rec.pairCool) rec.pairCool = { };
        var bodies = [], byId = { };
        for (var bi = 0; bi < actors.length; bi++) {
          var ba = actors[bi];
          if (!ba || ba.dragging) continue;   // 拖拽中 actor 由指针权威，不参与
          var statik = ba.asleep || zuMascotPhysManualAsleep(ba) || rec.menuYield ||
            (rec.isFree && !ba.flying);   // 睡眠/菜单 actor=静止障碍；v670 自由停放：停放中的演员同为静止障碍（用户摆位不被互撞推走）
          var bid = ba.physId || bi;
          byId[bid] = ba;
          bodies.push({
            id: bid,
            x: ba.x, y: ba.y, w: ba.w, h: ba.boxH || 56,
            vx: statik ? 0 : ba.vx * (1000 / 16.6),
            vy: statik ? 0 : ba.vy * (1000 / 16.6),
            movable: !statik
          });
        }
        if (bodies.length >= 2) {
          var resC = zuPetPhysCollide(bodies, {
            restitution: preset.restitution,
            iterations: 2,
            exempt: function (u, v) {
              var ua = byId[u.id], va = byId[v.id];
              if (!ua || !va) return true;
              return ua.stackedOn === va || va.stackedOn === ua ||
                zuMascotIsDescendant(ua, va) || zuMascotIsDescendant(va, ua);   // 叠塔支持关系豁免
            },
            pairs: rec.pairCool,
            now: now,
            cooldownMs: ZU_PET_PHYS_PAIR_COOL_MS
          });
          var outB = resC.bodies;
          for (var ri = 0; ri < outB.length && ri < bodies.length; ri++) {
            var oa = byId[outB[ri].id];
            if (!oa) continue;
            oa.x = outB[ri].x;
            oa.y = outB[ri].y;
            oa.vx = outB[ri].movable ? outB[ri].vx * 16.6 / 1000 : 0;
            oa.vy = outB[ri].movable ? outB[ri].vy * 16.6 / 1000 : 0;
            if (Math.abs(oa.vx) + Math.abs(oa.vy) < 0.05) { oa.vx = 0; oa.vy = 0; }   // 低于 3px/s 归零防常转
            if (!oa.flying && !oa.stackedOn && oa.movable !== false && !(rec && rec.isFree)) {
              oa.x = Math.max(0, Math.min(Math.max(0, maxStage - oa.w), oa.x));
              oa.y = zuMascotGroundY(rec, oa);
              oa.vy = 0;
              if (oa.el && oa.el.style) {
                oa.el.style.transform = "translate3d(" + oa.x + "px," + oa.y + "px,0)";
              }
            }
            if (oa.movable !== false && (oa.vx || oa.vy)) {
              oa.physBusyUntil = now + 600;
              keep = true;
            }
          }
          for (var ii = 0; ii < resC.impacts.length; ii++) {
            var imp = resC.impacts[ii];
            var fa = byId[imp.a], fbA = byId[imp.b];
            if (fa && fa.asleep !== true && !zuMascotPhysManualAsleep(fa)) {
              zuMascotSquashStart(fa, imp.speed, preset, now);
              keep = true;
            }
            if (fbA && fbA.asleep !== true && !zuMascotPhysManualAsleep(fbA)) {
              zuMascotSquashStart(fbA, imp.speed, preset, now);
              keep = true;
            }
          }
        }
      }
    }
    // ---------- Q 弹缩放分层（§8）：独立 style.scale 属性，不写 transform、不动碰撞框 ----------
    for (var qi = 0; qi < actors.length; qi++) {
      var qa = actors[qi];
      if (!qa || !qa.squashAt) continue;
      if (now < qa.squashAt + (qa.squashDur || 220)) {
        if (reduced === undefined) reduced = zuMascotReducedMotion();
        if (!reduced) {
          var scQ = zuPetPhysSquashScale(qa.squashAmp, (now - qa.squashAt) / (qa.squashDur || 220));
          try { qa.el.style.scale = scQ.sx.toFixed(3) + " " + scQ.sy.toFixed(3); } catch (eS) { }
          keep = true;
        } else {
          qa.squashAt = 0;
          try { qa.el.style.scale = ""; } catch (eS2) { }
        }
      } else {
        qa.squashAt = 0;
        qa.squashAmp = 0;
        try { qa.el.style.scale = ""; } catch (eS3) { }
      }
    }
    return keep;
  }

  function zuMascotPhysTick(ts) {
    zuMascotPhysRaf = 0;
    try {
    if (stale() || (!zuMascotIsEnabled() && !zuMascotPreviewRec)) return;
    // 30 步/秒预算（拖拽豁免）：未到拍点的帧只续约不步进；dt 按真实间隔封顶累积，落定时刻不变
    if (!zuMascotAnyDragging() && zuMascotPhysLastStepTs && ts - zuMascotPhysLastStepTs < ZU_MASCOT_PHYS_MIN_STEP_MS) {
      if (typeof requestAnimationFrame === "function") {
        zuMascotPhysRaf = requestAnimationFrame(zuMascotPhysTick);
        return;
      }
    }
    var dt = zuMascotPhysLastTs ? Math.min(40, Math.max(4, ts - zuMascotPhysLastTs)) : 16.6;
    zuMascotPhysLastTs = ts;
    zuMascotPhysLastStepTs = ts;
    var sc = dt / 16.6, now = Date.now(), keep = false, active = 0;
    if (zuMascotStages && zuMascotIsEnabled()) {
      zuMascotStages.forEach(function (rec) {
        zuMascotSyncLift(rec);   // 动画期逐物理步：只在抬升量变化时用缓存矩形重摆，不做几何查询
        if (rec && rec.stage && zuMascotStepPhysics(rec.actors, zuMascotStageW(rec), now, sc, rec)) keep = true;
        active += zuMascotPhysDynamicCount(rec);
      });
    }
    if (zuMascotIsEnabled() && zuMascotFreeRec && zuMascotFreeRec.stage) {
      // v670 自由停放入物理环：有界飞行/下落上塔/互撞由此驱动（此前 frec 从不进 PhysTick，
      // freeThrow 起飞后无步进环，演员悬停冻结到任一取消出口才落定）
      if (zuMascotStepPhysics(zuMascotFreeRec.actors, Math.max(320, zuMascotWinSize().w), now, sc, zuMascotFreeRec)) keep = true;
      active += zuMascotPhysDynamicCount(zuMascotFreeRec);
    }
    if (zuMascotPreviewRec && zuMascotPreviewRec.stage) {
      if (zuMascotStepPhysics(zuMascotPreviewRec.actors, zuMascotStageW(zuMascotPreviewRec), now, sc)) keep = true;
      active += zuMascotPhysDynamicCount(zuMascotPreviewRec);
    }
    /* v780 逐帧搭车钩子：胶囊行并入（12 域）需要跟随宠物地板变化即时让位舞台——借物理环节拍，
     * 不新增定时器；dragging 标志传出供拖拽豁免（拖动中舞台不抬，防拖靶漂移） */
    if (keep && typeof window !== "undefined" && window && typeof window.__zuCsMascotTick === "function") {
      try { window.__zuCsMascotTick({ dragging: zuMascotAnyDragging() === true }); } catch (eCsT) { }
    }
    zuMascotPhysDiag(keep ? 1 : 0, active);
    if (keep && typeof requestAnimationFrame === "function") {
      zuMascotPhysRaf = requestAnimationFrame(zuMascotPhysTick);
    } else {
      zuMascotPhysLastTs = 0;
      zuMascotPhysLastStepTs = 0;
    }
    } finally {
      if (stale() && zuMascotPhysRaf && typeof cancelAnimationFrame === "function") {
        try { cancelAnimationFrame(zuMascotPhysRaf); } catch (e) { }
        zuMascotPhysRaf = 0;
        zuMascotPhysLastTs = 0;
        zuMascotPhysDiag(0, 0);
        zuMascotPhysLastStepTs = 0;
      }
    }
  }

  function zuMascotArmPhys() {
    if (zuMascotPhysRaf || typeof requestAnimationFrame !== "function") return;
    if (!zuMascotPhysPending()) return;   // 全体演员静止：不拉空转环（验收 a）
    zuMascotPhysLastTs = 0;
    zuMascotPhysDiag(1, null);
    zuMascotPhysLastStepTs = 0;
    zuMascotPhysRaf = requestAnimationFrame(zuMascotPhysTick);
  }

  // 第三方精灵趣味动作桥：兼容原生/精灵双路径（睡着/拖拽/缺方法自动 no-op，绝不抛错）
  function zuMascotSpriteCheer(actor, animName, now) {
    if (!actor || !actor.entry || !zuMascotIsSpriteEntry(actor.entry)) return false;
    if (actor.dragging || actor.flying || actor.asleep || zuMascotPhysManualAsleep(actor)) return false;
    var an = actor.adapter && actor.adapter.animator;
    if (!an || typeof an.enter !== "function" || an.ext) return false;   // 不强清正在播放的扩展动作
    var target = (typeof ZU_PET_ROWS === "object" && ZU_PET_ROWS && ZU_PET_ROWS[animName]) ? animName : "waving";
    if (typeof ZU_PET_ROWS === "object" && ZU_PET_ROWS && !ZU_PET_ROWS[target]) return false;
    try {
      if (actor.patrol && actor.patrol.until) {
        actor.patrol.until = 0;
        actor.patrol.nextAt = Math.max(actor.patrol.nextAt || 0, now + 2400);
      }
      an.enter(target, now, true);
      return true;
    } catch (eC) { return false; }
  }
  function zuMascotActorDir(a) {
    if (a && a.entry && zuMascotIsSpriteEntry(a.entry)) {
      if (a.patrol && a.patrol.dir) return a.patrol.dir > 0 ? "right" : "left";
      return a.dir || "right";
    }
    return (a && a.dir) || "right";
  }
  function zuMascotActorFlipDir(a) {
    if (!a) return;
    if (a.entry && zuMascotIsSpriteEntry(a.entry)) {
      if (a.patrol) a.patrol.dir = a.patrol.dir > 0 ? -1 : 1;
      a.dir = zuMascotActorDir(a);
    } else {
      a.dir = a.dir === "right" ? "left" : "right";
    }
  }
  function zuMascotActorWalking(a, now) {
    if (!a) return false;
    if (a.entry && zuMascotIsSpriteEntry(a.entry)) {
      return !!(a.patrol && a.patrol.until && a.patrol.until > now);
    }
    return (a.walkSteps || 0) > 0;
  }

  function zuMascotEnforceGroundAndMini(actors, stageW, now, reduced, rec) {
    var maxStage = Math.max(60, (stageW || 320) - 36);
    var groundMains = [], freeMinis = [], i, j;
    for (i = 0; i < actors.length; i++) {
      var a = actors[i];
      if (!a || a.dragging || a.flying || a.stackedOn) continue;
      if (a.x > maxStage - a.w) {
        a.x = Math.max(0, maxStage - a.w);
        if (a.userPlaced) a.homeX = a.x;
        a.el.style.transform = "translate3d(" + a.x + "px," + a.y + "px,0)";
      }
      if (zuMascotIsMiniKind(a.kind)) freeMinis.push(a);
      else groundMains.push(a);
    }
    groundMains.sort(function (u, v) { return u.x - v.x; });
    var minGap = groundMains.length > 1 ? Math.min(48, Math.max(26, Math.floor((maxStage - 40) / groundMains.length))) : 48;
    // 趣味互动：大伙伴迎面走近（兼容原生＋第三方精灵，防重叠推开前用中心距判定，清醒才打招呼）
    var greetDist = Math.max(48, minGap + 14);
    if (groundMains.length > 1) {
      for (i = 0; i < groundMains.length; i++) {
        var ga = groundMains[i];
        if (!ga || ga.asleep || zuMascotPhysManualAsleep(ga) || !zuMascotActorWalking(ga, now)) continue;
        var gaDir = zuMascotActorDir(ga);
        for (j = i + 1; j < groundMains.length; j++) {
          var gb = groundMains[j];
          if (!gb || gb.asleep || zuMascotPhysManualAsleep(gb) || !zuMascotActorWalking(gb, now)) continue;
          var gbDir = zuMascotActorDir(gb);
          var centerGap = Math.abs((gb.x + gb.w / 2) - (ga.x + ga.w / 2));
          if (centerGap < greetDist && gaDir === "right" && gbDir === "left" && now > (ga.bumpUntil || 0) && now > (gb.bumpUntil || 0) && now > (ga.greetCdUntil || 0) && now > (gb.greetCdUntil || 0)) {
            zuMascotActorFlipDir(ga);
            zuMascotActorFlipDir(gb);
            ga.bumpUntil = now + 650;
            gb.bumpUntil = now + 650;
            ga.greetCdUntil = now + 4500;
            gb.greetCdUntil = now + 4500;
            var greetJoy = ((zuMascotTickIdx + i + j) % 3 === 0);
            if (greetJoy) {
              ga.happyUntil = Math.max(ga.happyUntil || 0, now + 900);
              gb.happyUntil = Math.max(gb.happyUntil || 0, now + 900);
            }
            if (ga.entry && zuMascotIsSpriteEntry(ga.entry)) zuMascotSpriteCheer(ga, greetJoy ? "jumping" : "waving", now);
            if (gb.entry && zuMascotIsSpriteEntry(gb.entry)) zuMascotSpriteCheer(gb, greetJoy ? "jumping" : "waving", now);
            zuMascotFunCheck(rec || null, ga, "greet", now);
          }
        }
      }
    }
    for (i = 1; i < groundMains.length; i++) {
      var left = groundMains[i - 1], right = groundMains[i];
      var gap = (right.x + right.w / 2) - (left.x + left.w / 2);
      if (gap < minGap) {
        var push = (minGap - gap) * 0.25;
        left.x = Math.max(0, left.x - push);
        right.x = Math.min(maxStage - right.w, right.x + push);
        left.el.style.transform = "translate3d(" + Math.round(left.x) + "px," + left.y + "px,0)";
        right.el.style.transform = "translate3d(" + Math.round(right.x) + "px," + right.y + "px,0)";
      }
    }
    if (reduced) return;
    for (i = 0; i < freeMinis.length; i++) {
      for (j = i + 1; j < freeMinis.length; j++) {
        var ma = freeMinis[i], mb = freeMinis[j];
        if (Math.abs(ma.x - mb.x) < 24 && ma.walkSteps > 0 && mb.walkSteps > 0 && now > ma.bumpUntil && now > mb.bumpUntil) {
          if (ma.dir !== mb.dir) {
            ma.dir = ma.dir === "right" ? "left" : "right";
            mb.dir = mb.dir === "right" ? "left" : "right";
            ma.bumpUntil = now + 500;
            mb.bumpUntil = now + 500;
          } else if (ma.leapTicks <= 0 && mb.leapTicks <= 0) {
            var rear = (ma.dir === "right" ? ma.x < mb.x : ma.x > mb.x) ? ma : mb;
            rear.leapTicks = 6;
            rear.bumpUntil = now + 700;
          }
        }
      }
    }
  }

  function zuMascotRenderActor(rec, actor, workPose, now, maxTowerDepth, reduced) {
    if (!actor || !actor.ctx) return;
    var pose = "idle", opts = {};
    var polite = actor.stage && actor.stage.getAttribute && actor.stage.getAttribute("data-polite");
    if (actor.entry && zuMascotIsSpriteEntry(actor.entry)) {
      // sprite actor：姿态由 adapter/animator 驱动（拖拽方向、悬停、环视、running），不走原生 untils 链
      zuMascotRenderSpriteActor(rec, actor, now, reduced, polite);
      return;
    }
    if (actor.thinkingMove && (reduced || polite || (workPose !== "thinking" && workPose !== "building") || now < actor.slashUntil)) zuMascotStopThinkingMove(actor);
    if (workPose) actor.lastActiveAt = now;
    if (actor.kind === "glm" && now < actor.glmCodeUntil) opts.glmCode = true;
    if (actor.kind === "cat" && (maxTowerDepth >= 3 || now < actor.chromaUntil)) {
      opts.chroma = true;
    }
    // 趣味彩蛋：≥3 层高塔塔顶佩戴小王冠（未被拖拽/飞行、头上无其他未拖拽伙伴）
    if (!actor.dragging && !actor.flying && zuMascotStackDepth(actor) >= 3 && rec && Array.isArray(rec.actors)) {
      var hasRider = false;
      for (var ri = 0; ri < rec.actors.length; ri++) {
        if (rec.actors[ri] && rec.actors[ri].stackedOn === actor && !rec.actors[ri].dragging) { hasRider = true; break; }
      }
      if (!hasRider) opts.crown = true;
    }
    /* Pet 3.0 姿态级联（PC4）：手动睡眠夹在拖拽/飞行之下、peek 之上；睡姿三套三段走
     * zuPetAnim.sleepPose（缺门面回落 sleeping/waking）；睡眠门在读数层，不写 actor 状态。
     * V1 pickAnim 姿态级联已删（X14）——一次性动画走 extraPose（ZU_MASCOT_PC4_API.playAnim）。 */
    var bhvSleepPhase = zuMascotBhvSleepStateOf(actor);
    if (actor.floorJump) {
      pose = "leap";
      opts.dir = actor.dir;
    } else if (actor.dragging || actor.flying) {
      pose = "drag";
    } else if (bhvSleepPhase === "enter" || bhvSleepPhase === "loop") {
      pose = zuMascotBhvSleepPoseOf(actor, bhvSleepPhase === "enter" ? "start" : "loop");   // 手动睡眠压过工作/until 链
    } else if (bhvSleepPhase === "exit") {
      pose = zuMascotBhvSleepPoseOf(actor, "end");
    } else if (polite === "peek") {
      pose = "peek";
    } else if (now < actor.angryUntil) {
      pose = "angry";
    } else if (now < actor.tickleUntil) {
      pose = "tickle";
      opts.sym = "heart";
    } else if (now < actor.pokeUntil && actor.pokePose) {
      pose = actor.pokePose;
    } else if (now < actor.squashUntil) {
      pose = "squash";
    } else if (now < actor.happyUntil) {
      pose = "happy";
      opts.sym = actor.sym || "heart";
    } else if (now < actor.slashUntil && actor.slashPose) {
      pose = actor.slashPose;
    } else if (rec.taskPose === "error") {
      pose = "error";
    } else if (now < actor.wakeUntil) {
      pose = "waking";
    } else if (workPose) {
      pose = workPose;
      if (!reduced && !polite && !rec.isFree && (workPose === "thinking" || workPose === "building")) {
        var elapsed = Math.max(0, now - rec.taskPoseSince);
        var clock = elapsed + actor.idx * 550;
        var beat = clock % 8000;
        if (elapsed >= 6000) {
          if (beat >= 7000) {
            pose = "idle-wave";
            var cycle = Math.floor(clock / 8000);
            if (!actor.thinkingMove && actor.thinkingCycle !== cycle) {
              actor.thinkingCycle = cycle;
              zuMascotStartThinkingMove(rec, actor, cycle, now);
            }
          } else if (beat >= 6400) pose = "idle-look";
        }
        if (actor.thinkingMove) {
          var activeMove = actor.thinkingMove;
          pose = activeMove.dx ? "walk" : "leap";
          var direction = now - activeMove.start < activeMove.duration / 2 ? activeMove.dx : -activeMove.dx;
          opts.dir = direction ? (direction > 0 ? "right" : "left") : actor.dir;
        }
      }
    } else if (now < actor.writeUntil) {
      pose = "write";
    } else if (now < actor.theaterUntil && actor.theaterPose) {
      pose = actor.theaterPose;
    } else if (actor.leapTicks > 0 && !actor.stackedOn && !reduced) {
      pose = "leap";
      var stepL = actor.dir === "right" ? 5 : -5;
      var maxXL = Math.max(40, (actor.stage.clientWidth || 240) - actor.w - 36);
      var leapX = Math.max(0, Math.min(maxXL, actor.x + stepL));
      if (zuMascotStartFloorJump(rec, actor, leapX, maxXL, now)) {
        actor.floorJump.fromY -= Math.round(Math.sin((6 - actor.leapTicks) / 7 * Math.PI) * 18);
        actor.leapTicks = 0;
      } else {
        actor.x = leapX;
        actor.y = zuMascotGroundY(rec, actor);
        var ly = actor.y - Math.round(Math.sin((7 - actor.leapTicks) / 7 * Math.PI) * 18);
        actor.leapTicks--;
        actor.el.style.transform = "translate3d(" + actor.x + "px," + (actor.leapTicks ? ly : actor.y) + "px,0)";
      }
      opts.dir = actor.dir;
    } else if (now < actor.bumpUntil) {
      pose = "idle-wave";
    } else if (actor.walkSteps > 0 && !actor.stackedOn && !reduced && !actor.placement) {
      pose = "walk";
      opts.dir = actor.dir;
      var maxX = Math.max(40, zuMascotStageW(rec) - actor.w - 36);
      var step = actor.speed || 2;
      var nextX = Math.max(0, Math.min(maxX, actor.x + (actor.dir === "right" ? step : -step)));
      if (zuMascotStartFloorJump(rec, actor, nextX, maxX, now)) {
        pose = "leap";
      } else {
        if (nextX >= maxX) actor.dir = "left";
        else if (nextX <= 0) actor.dir = "right";
        actor.x = Math.round(nextX * 10) / 10;
        actor.y = zuMascotGroundY(rec, actor);
        // 100ms 主循环不写动态体位置（§1）：碰撞/弹簧在途时物理步是唯一写者
        if (now >= actor.physBusyUntil) {
          actor.el.style.transform = "translate3d(" + actor.x + "px," + actor.y + "px,0)";
        }
      }
      actor.walkSteps--;
    } else if (now < actor.extraUntil && actor.extraPose) {
      pose = actor.extraPose;
    } else {
      var mod30 = (zuMascotTickIdx + actor.idx * 7) % 30;
      if (mod30 === 18) opts.blink = true;
      else if (mod30 === 10 || mod30 === 11) opts.glance = 1;
      else if (mod30 === 24 || mod30 === 25) opts.glance = -1;
      if (Math.floor((zuMascotTickIdx + actor.idx * 3) / 6) % 2) opts.breath = true;
      if (!reduced && now >= actor.nextExtraAt && !actor.stackedOn) {
        var isMini = zuMascotIsMiniKind(actor.kind);
        actor.nextExtraAt = now + (isMini ? (1200 + Math.floor(Math.random() * 2000)) : (4200 + Math.floor(Math.random() * 4800)));
        if (!isMini && !actor.placement && Math.abs(actor.x - (actor.homeX || 0)) > 28) {
          var distHome = (actor.homeX || 0) - actor.x;
          actor.dir = distHome >= 0 ? "right" : "left";
          actor.walkSteps = Math.max(8, Math.min(36, Math.round(Math.abs(distHome) / (actor.speed || 1.8))));
        } else {
          var roll = (zuMascotTickIdx + actor.idx + Math.floor(Math.random() * 6)) % 7;
          if (!isMini && actor.kind === "dragon" && roll === 6 && rec && rec.actors.length > 1) {
            for (var k = 0; k < rec.actors.length; k++) {
              var peer = rec.actors[k];
              peer.theaterUntil = now + 2600;
              peer.theaterPose = peer.kind === "dragon" ? "dragonFlame" : (peer.kind === "cat" ? "scared" : "idle-look");
            }
          } else if (!isMini && roll === 5 && rec && rec.actors.length > 1) {
            for (var k2 = 0; k2 < rec.actors.length; k2++) {
              rec.actors[k2].theaterUntil = now + 2400;
              rec.actors[k2].theaterPose = "chaseDot";
            }
          } else if ((actor.kind === "cat" || actor.kind === "cowboy") && roll === 4 && rec && rec.actors.length > 1) {
            var hopPeer = null;
            for (var kh = 0; kh < rec.actors.length; kh++) {
              var hp = rec.actors[kh];
              if (hp !== actor && !hp.dragging && !hp.flying && Math.abs(hp.x - actor.x) < 76 && zuMascotStackDepth(hp) < ZU_MASCOT_MAX_TOWER) { hopPeer = hp; break; }
            }
            if (hopPeer) {
              actor.flying = true;
              actor.vx = (hopPeer.x - actor.x) / 14;
              actor.vy = -5.8;
              zuMascotArmPhys();
            }
          } else if (!actor.placement && ((isMini && roll <= 4) || (!isMini && roll <= 1))) {
            if (zuMascotStageW(rec) > 120) {
              actor.walkSteps = isMini ? (26 + Math.floor(Math.random() * 30)) : (14 + Math.floor(Math.random() * 18));
              actor.dir = isMini ? (Math.random() < 0.5 ? "right" : "left") : (actor.x > 120 ? "left" : "right");
            }
          } else {
            var extras = ["idle-look", "idle-wave", "idle-laptop", "music"];
            actor.extraPose = extras[(roll + actor.idx) % extras.length];
            actor.extraUntil = now + 3200;
          }
        }
      }
    }

    var drawTick = reduced && pose === workPose ? 0 : zuMascotTickIdx + actor.idx;
    var isChromaDraw = actor.kind === "cat" && (pose === "chroma" || (opts && opts.chroma));
    var isMiniKind = zuMascotIsMiniKind(actor.kind);
    var isFelineKind = actor.kind === "cat" || actor.kind === "glm" || actor.kind === "dragon" || actor.kind === "whale";
    var drawTickSig;
    if (isChromaDraw) drawTickSig = "c" + drawTick;
    else if (pose === "sleep" || pose === "sleeping" || pose.indexOf("sleepCrouch") === 0 || pose.indexOf("sleepProne") === 0) drawTickSig = "s" + (Math.floor(drawTick / 5) % 2);
    else if (pose === "idle" && !isMiniKind && !isFelineKind) drawTickSig = "i0";
    else if (pose === "scared" || pose === "leap") drawTickSig = "x0";
    else drawTickSig = "t" + (drawTick % 24);   // lcm(2,3,4,6,8)=24，兼容迷你蟹 8 拍走路循环不跳帧
    var drawKey = actor.kind + "|" + pose + "|" + drawTickSig + "|" + (opts.blink ? 1 : 0) + (opts.glance || 0) + (opts.breath ? 1 : 0) + (opts.dir || "") + (opts.sym || "") + (opts.chroma ? 1 : 0) + (opts.glmCode ? 1 : 0) + (opts.crown ? 1 : 0) + (opts.miniMood || "");
    if (actor.lastNativeDrawKey !== drawKey || actor.drawnTop == null) {
      actor.ctx.clearRect(0, 0, actor.cv.width, actor.cv.height);
      actor.drawnTop = zuMascotDraw(actor.ctx, actor.kind, pose, drawTick, opts);
      actor.lastNativeDrawKey = drawKey;
    }
  }

  // 趣味彩蛋：轻戳/逗笑塔底或塔中时，整座塔自下而上依次真 Q 弹晃动＋挥手（零新增定时器）
  function zuMascotShakeTower(rec, base, now) {
    if (!rec || !Array.isArray(rec.actors) || !base) return;
    var depthBase = zuMascotStackDepth(base);
    var cfgS = zuMascotPhysCfg();
    var presetS = zuPetPhysPreset(cfgS.preset);
    var anySquash = false;
    for (var i = 0; i < rec.actors.length; i++) {
      var a = rec.actors[i];
      if (!a || a === base || a.dragging || a.flying) continue;
      if (!zuMascotIsDescendant(a, base)) continue;
      var delta = Math.max(1, zuMascotStackDepth(a) - depthBase);
      var dur = Math.min(900, 320 + delta * 110);
      a.bumpUntil = Math.max(a.bumpUntil || 0, now + dur);   // 保留挥手可见（不被静态 squash 帧盖掉）
      if (zuMascotPhysOn(rec) && typeof zuMascotSquashStart === "function") {
        zuMascotSquashStart(a, Math.min(480, 200 + delta * 55), presetS, now);
        anySquash = true;
      }
    }
    if (anySquash) zuMascotArmPhys();
  }

  // 纯本地陪伴成就（zusage3.petFun；零 IPC、零定时器、全 try/catch 容错）
  var zuMascotFunMem = null;
  function zuMascotFunDayKey(now) {
    var d = new Date(now);
    var m = d.getMonth() + 1, day = d.getDate();
    return d.getFullYear() + "-" + (m < 10 ? "0" : "") + m + "-" + (day < 10 ? "0" : "") + day;
  }
  function zuMascotFunLoad(now) {
    var day = zuMascotFunDayKey(now);
    var st = null;
    try {
      if (typeof localStorage !== "undefined" && localStorage && typeof localStorage.getItem === "function") {
        var raw = localStorage.getItem("zusage3.petFun");
        if (raw) st = JSON.parse(raw);
      }
    } catch (e) { st = null; }
    if (!st || typeof st !== "object") st = zuMascotFunMem || { date: day, tickle: 0, greet: 0, done: {} };
    if (!st.done || typeof st.done !== "object") st.done = {};
    if (st.date !== day) { st.date = day; st.tickle = 0; }
    if (typeof st.tickle !== "number" || !isFinite(st.tickle)) st.tickle = 0;
    if (typeof st.greet !== "number" || !isFinite(st.greet)) st.greet = 0;
    zuMascotFunMem = st;
    return st;
  }
  function zuMascotFunSave(st) {
    zuMascotFunMem = st;
    try {
      if (typeof localStorage !== "undefined" && localStorage && typeof localStorage.setItem === "function") {
        localStorage.setItem("zusage3.petFun", JSON.stringify(st));
      }
    } catch (e) { }
  }
  function zuMascotFunBurst(rec, actor) {
    if (!rec || !actor) return;
    if (!rec.sparks) rec.sparks = [];
    for (var i = 0; i < 10 && rec.sparks.length < 40; i++) {
      rec.sparks.push({
        x: (actor.x || 0) + Math.round((actor.w || 56) / 2) + Math.round((Math.random() - 0.5) * 34),
        y: 36 + (actor.y || 0) + Math.round((Math.random() - 0.5) * 18),
        vy: -0.9 - Math.random() * 1.1,
        hue: (i * 36 + Math.floor(Math.random() * 25)) % 360,
        life: 8
      });
    }
    rec.fxClean = false;
  }
  function zuMascotFunCheck(rec, actor, kind, now) {
    if (!actor || typeof now !== "number") return;
    var st = zuMascotFunLoad(now);
    var unlocked = null;
    if (kind === "tickle") {
      st.tickle++;
      if (st.tickle >= 10 && !st.done.tickle_10) {
        st.done.tickle_10 = 1;
        unlocked = { zh: "成就：开心搭档！今天逗笑伙伴 10 次啦～", en: "Badge: Joy Buddy! Made pets laugh 10 times today!" };
      }
    } else if (kind === "tower_4") {
      if (!st.done.tower_4) {
        st.done.tower_4 = 1;
        unlocked = { zh: "成就：杂技大师！首次叠出 4 层高塔！", en: "Badge: Acrobat! Built a 4-tier pet tower!" };
      }
    } else if (kind === "greet") {
      st.greet++;
      if (st.greet >= 10 && !st.done.greet_10) {
        st.done.greet_10 = 1;
        unlocked = { zh: "成就：社牛小分队！伙伴互打招呼 10 次！", en: "Badge: Social Squad! 10 friendly greetings!" };
      }
    } else if (kind === "late_night") {
      var hr = new Date(now).getHours();
      if ((hr >= 23 || hr < 6) && !st.done.late_night) {
        st.done.late_night = 1;
        unlocked = { zh: "成就：夜猫子战友！这么晚还陪着你。", en: "Badge: Night Owl! Still keeping you company." };
      }
    }
    zuMascotFunSave(st);
    if (!unlocked) return;
    if (rec) zuMascotFunBurst(rec, actor);
    try {
      var pk = typeof zuMascotActorPetKey === "function" ? zuMascotActorPetKey(actor) : "";
      if (pk && typeof zuMascotPc4FactSay === "function") {
        var isEn = typeof curLang !== "undefined" && curLang === "en";
        zuMascotPc4FactSay(pk, isEn ? unlocked.en : unlocked.zh, 5500);
      }
    } catch (e) { }
  }

  function zuMascotStepChromaFx(rec, actors, sw, now, reduced) {
    if (!rec || !rec.stage) return;
    if (reduced) { if (rec.sparks) rec.sparks = []; return; }
    if (!rec.sparks) rec.sparks = [];
    var baseHues = { clawd: 18, glm: 235, dragon: 200, whale: 210, cowboy: 42, minicrab: 32 };
    for (var i = 0; i < actors.length; i++) {
      var a = actors[i];
      if (!a) continue;
      var catGlow = a.kind === "cat" && (a.dragging || a.flying || a.walkSteps > 0 || now < a.happyUntil || now < a.chromaUntil) && (now < a.chromaUntil || zuMascotStackDepth(a) >= 3);
      var allSpark = (now < (a.tickleUntil || 0)) || (zuMascotStackDepth(a) >= 3 && (a.dragging || a.flying || now < (a.happyUntil || 0)));
      if ((catGlow || allSpark) && rec.sparks.length < 36) {
        var hue = a.kind === "cat"
          ? ((zuMascotTickIdx * 24 + i * 60 + Math.floor(Math.random() * 90)) % 360)
          : (((baseHues[a.kind] != null ? baseHues[a.kind] : (i * 65 + 160)) + Math.floor((Math.random() - 0.5) * 32) + 360) % 360);
        rec.sparks.push({
          x: a.x + Math.round((a.w || 56) / 2) + Math.round((Math.random() - 0.5) * 26),
          y: 44 + a.y + Math.round((Math.random() - 0.5) * 14),
          vy: -0.6 - Math.random() * 0.8,
          hue: hue,
          life: 6
        });
      }
    }
    if (!rec.sparks.length && (!rec.fx || rec.fxClean)) return;
    var isFreeStage = !!rec.isFree;
    var minY = 0, maxY = 56, minX = 0, maxX = Math.max(240, sw || 320);
    if (rec.sparks.length) {
      if (isFreeStage) {
        minX = rec.sparks[0].x; maxX = minX;
        minY = rec.sparks[0].y; maxY = minY;
        for (var bi = 1; bi < rec.sparks.length; bi++) {
          var sb = rec.sparks[bi];
          if (sb.x < minX) minX = sb.x;
          if (sb.x > maxX) maxX = sb.x;
          if (sb.y < minY) minY = sb.y;
          if (sb.y > maxY) maxY = sb.y;
        }
        minX = Math.floor(minX - 8); maxX = Math.ceil(maxX + 12);
        minY = Math.floor(minY - 12); maxY = Math.ceil(maxY + 8);
      } else {
        for (var bi2 = 0; bi2 < rec.sparks.length; bi2++) {
          if (rec.sparks[bi2].y < minY) minY = rec.sparks[bi2].y;
        }
      }
    }
    var fxW = isFreeStage ? Math.max(64, Math.ceil((maxX - minX) / 64) * 64) : Math.max(240, sw || 320);
    var fxH = isFreeStage ? Math.max(64, Math.ceil((maxY - minY) / 64) * 64) : Math.min(400, 72 + Math.max(0, Math.ceil(-minY + 12)));
    var offX = isFreeStage ? -minX : 0;
    var offY = isFreeStage ? -minY : (fxH - 72);
    if (!rec.fx) {
      var fx = document.createElement("canvas");
      fx.className = "zu-mascot-fx";
      fx.width = fxW;
      fx.height = fxH;
      rec.stage.appendChild(fx);
      rec.fx = fx;
      rec.fxCtx = fx.getContext ? fx.getContext("2d") : null;
    } else if (isFreeStage) {
      // 自由舞台按 64px 量化且只扩不缩，避免每 100ms 重建 backing store
      if (rec.fx.width < fxW) rec.fx.width = fxW;
      if (rec.fx.height < fxH) rec.fx.height = fxH;
      fxW = rec.fx.width;
      fxH = rec.fx.height;
    } else {
      if (rec.fx.width !== fxW) rec.fx.width = fxW;
      if (rec.fx.height !== fxH) rec.fx.height = fxH;
    }
    if (rec.fx.style) {
      rec.fx.style.width = fxW + "px";
      rec.fx.style.height = fxH + "px";
      if (isFreeStage) {
        rec.fx.style.left = minX + "px";
        rec.fx.style.top = minY + "px";
        rec.fx.style.bottom = "auto";
      } else {
        rec.fx.style.left = "0px";
        rec.fx.style.bottom = "0px";
        rec.fx.style.top = "auto";
      }
    }
    var ctx = rec.fxCtx;
    if (!ctx) return;
    ctx.clearRect(0, 0, rec.fx.width, rec.fx.height);
    if (!rec.sparks.length) { rec.fxClean = true; return; }
    rec.fxClean = false;
    var next = [];
    for (var j = 0; j < rec.sparks.length; j++) {
      var sp = rec.sparks[j];
      sp.y += sp.vy;
      sp.life--;
      if (sp.life <= 0) continue;
      ctx.fillStyle = zuMascotHslRgb(sp.hue, 92, 68);
      ctx.fillRect(Math.round(sp.x + offX), Math.round(sp.y + offY), 3, 3);
      next.push(sp);
    }
    rec.sparks = next;
  }

  // ---------- X09（PC4 Beta）：昼夜摆件/环境层并入 A06 env-scene ----------
  // mascot 不再自绘昼夜摆件（X09 收口：本地摆件自绘、点击切换与交互件容器已随 V1 链整体删除）；
  // 环境层由 pc4CreateEnvFx（05-pet-env-fx，{mount,update,dispose}）统一渲染：
  // 单窗口单层、rAF 自调度、pointer-events:none。env-fx 分片缺席时一行空转守卫（不回退本地自绘）。
  function zuMascotEnvFxDispose() {
    if (zuMascotEnvFx && typeof zuMascotEnvFx.dispose === "function") { try { zuMascotEnvFx.dispose(); } catch (e) { } }
    zuMascotEnvFx = null;
    zuMascotEnvFxHost = null;
    zuMascotEnvFxHostRec = null;
    zuMascotEnvFxRegionLast = undefined;   // 挂载迁移后强制重发区域（env-fx 实例会复位 regionMode）
    zuMascotEnvFxRegionMode = null;
    zuMascotEnvFxInert = false;
  }

  /* ---------- D+ F03/F04/F06：窗口环境统一场景 ----------
   * 单一 Surface 架构（证据见 W2 报告）：env-fx setRegion 负坐标合法、canvas 可溢出宿主盒
   * （overflow:visible）；D+2 G02 起多演员=每演员独立局部矩形（相交合并），不再是聚合
   * 包围盒——演员之间的空隙不再被天气覆盖；粒子预算是 fx 侧固定档（local 24 / window 64，
   * work×1/3）不随舞台/演员数复制，多区域合计由 fx 侧 regionMax×local 档与 ≤2M backing
   * 兜底仲裁。Surface 数量最小（1），dispose 全清。单个 RenderStage 不再拥有创建/销毁/
   * 迁挂权限：总拍（及 Notify 即时渲）在布局/物理/叠塔完成后统一收集→去重→算区域/资格→
   * 一次 reconcile→只随真实宿主变化提交 mount/reattach。 */

  /* D+ F04：作用域关系验证的 inert 探针——只有「包含该宿主」的 inert 工作区根
   * （data-root-workspace-surface=inert，宿主 RootWorkspaceContent 真实状态位，已核 asar）
   * 才使其不可见；不再全 document 找任意 inert 就判所有场景失效，装饰性 aria-hidden
   * （宠物舞台/画布自身）不相干。祖先遍历只在统一场景对账点做（每拍一次/舞台），不在
   * env-fx 每动画帧做（帧探针只读缓存位）。 */
  function zuMascotInsideInertRoot(el) {
    var n = el, guard = 0;
    while (n && guard++ < 64) {
      try {
        if (n.getAttribute && n.getAttribute("data-root-workspace-surface") === "inert") return true;
      } catch (eA) { return false; }
      n = n.parentElement || n.parentNode || null;
    }
    return false;
  }

  /* 真实宿主隐藏（display:none / 未布局 → 零客户矩形）；无 API 的受限环境不误判。 */
  function zuMascotHostRectsVisible(host) {
    try {
      if (host && typeof host.getClientRects === "function") {
        var r = host.getClientRects();
        if (r && r.length === 0) return false;
      }
    } catch (eHr) { }
    return true;
  }

  /* D+ F04：舞台进入统一场景的合法性——renderer 有效由调用方总拍门保证；这里判
   * 连接、礼貌隐藏、工作区 interactive（作用域关系）、Pane/宿主隐藏、Composer 被接管
   * （data-polite=hide 一并覆盖）。focused≠visible：焦点从不参与本判定（非焦点合法
   * 可见 Pane 照常参与场景）。预览舞台走独立通道，永不入生产场景。 */
  function zuMascotStageHost(stage) {
    var found = null;
    if (zuMascotStages) zuMascotStages.forEach(function (rec) { if (!found && rec.stage === stage) found = rec.host; });
    return found || stage;   // 未入册（预览等）退回自身，与升层前 `stage.parentElement || stage` 同义
  }

  function zuMascotStageSceneLegal(rec) {
    if (!rec || rec.isPreview || !rec.stage || rec.stage.isConnected === false) return false;
    try {
      if (rec.stage.getAttribute && rec.stage.getAttribute("data-polite") === "hide") return false;
    } catch (eP) { }
    if (rec.isFree) return true;   // 窗口级舞台：不锚工作区 Pane，工作区 inert 的作用域关系不成立
    var host = rec.host;
    if (!host || host.isConnected === false) return false;
    if (zuMascotInsideInertRoot(host)) return false;
    if (!zuMascotHostRectsVisible(host)) return false;
    return true;
  }

  /* F06 脚线（stage 本地 y，向下为正）：free 顶锚 = y+boxH；composer 底锚
   * （CSS bottom:-1px 基线 + translateY）= stageH+1+y。两套定位不再共用同一公式。 */
  function zuMascotActorFootStageY(rec, a) {
    if (rec.isFree) return a.y + (a.boxH || 56);
    var sh = 56;
    try { if (rec.stage && rec.stage.clientHeight > 0) sh = rec.stage.clientHeight; } catch (eSh) { }
    return sh + 1 + a.y;
  }

  function zuMascotEnvStageHasActors(rec) {
    if (!rec || !rec.actors) return false;
    for (var i = 0; i < rec.actors.length; i++) {
      var a = rec.actors[i];
      if (a && typeof a.x === "number" && isFinite(a.x) && typeof a.y === "number" && isFinite(a.y) && (a.boxH || 0) > 0) return true;
    }
    return false;
  }

  /* 挂载宿主选择：文档序最前的「合法可见且有合法演员」舞台（顺序无关的确定性选择；
   * 空/隐藏/被 inert 覆盖的舞台不取得所有权）。无 compareDocumentPosition 的受限环境
   * 按注册序首个（夹具确定性）。 */
  function zuMascotEnvPickStageHost() {
    var best = null;
    var consider = function (rec) {
      if (!zuMascotStageSceneLegal(rec) || !zuMascotEnvStageHasActors(rec)) return;
      if (!best) { best = rec; return; }
      try {
        if (rec.stage !== best.stage && typeof rec.stage.compareDocumentPosition === "function" &&
            (rec.stage.compareDocumentPosition(best.stage) & 2) === 2) best = rec;   // rec 在 best 之前
      } catch (eDoc) { }
    };
    if (zuMascotStages) zuMascotStages.forEach(consider);
    consider(zuMascotFreeRec);
    return best;
  }

  /* 统一场景演员收集：全部合法可见舞台 → 视口坐标锚点（中心 x + 脚线 y）→ 圆整去重
   * （重复演员/同位演员只计一次；输出按坐标排序，场景与遍历顺序无关）。 */
  function zuMascotEnvSceneActors() {
    var pts = [], keys = [];
    var addRec = function (rec) {
      if (!zuMascotStageSceneLegal(rec)) return;
      var ox = 0, oy = 0;
      if (!rec.isFree) {
        var g = rec.geo;
        if (g && g.sr) { ox = g.sr.x; oy = g.sr.y; }
      }
      for (var i = 0; i < rec.actors.length; i++) {
        var a = rec.actors[i];
        if (!a || typeof a.x !== "number" || !isFinite(a.x) || typeof a.y !== "number" || !isFinite(a.y)) continue;
        if (!((a.boxH || 0) > 0)) continue;   // 无效几何演员不进场景
        var w = (typeof a.w === "number" && a.w > 0 && isFinite(a.w)) ? a.w : 48;
        var cx = ox + a.x + w / 2, feet = oy + zuMascotActorFootStageY(rec, a);
        var key = Math.round(cx) + ":" + Math.round(feet);
        if (keys.indexOf(key) >= 0) continue;
        keys.push(key);
        pts.push({ cx: cx, feet: feet });
      }
    };
    if (zuMascotStages) zuMascotStages.forEach(addRec);
    addRec(zuMascotFreeRec);
    pts.sort(function (p, q) { return p.cx - q.cx || p.feet - q.feet; });
    return pts;
  }

  function zuMascotRegionEq(a, b) {
    if (a === b) return true;
    if (!a || !b) return false;
    return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
  }

  /* F-P1-1 + D+ F11：env-fx 的 view/scope 喂入源。scope=V2 配置 effectScope；view=低频
   * weather-get 维护的快照缓存（仅 scope∈{local,window} 且 consent===true 且有城市时发起，
   * 60s 发起节流/TTL 照旧）。D+ F11：有效天气配置代际（zuMascotEnvFxWxGen）在语义变化时
   * 立即失效——捕获点=配置推送接缝（订阅通道 kind:"pc4-evt" 的 config.changed 帧，
   * changedPaths 触及 environment.weather.* 即 bump；主进程每次 patch 成功都推该帧，
   * 拍间 A→B→A 不漏）+ 总拍指纹兜底（scope|consent|placeKey）。bump≠立即联网。
   * 回包写入缓存前完成全部闸门：renderer 有效、请求序号（更新请求已发出即失效）、
   * scope/consent/city 仍可喂、地点 placeKey 匹配、配置代际/revision 匹配、snapshot
   * 地点/纪元自洽、未过期非 stale。同地点新 city 对象引用不再作废缓存（placeKey 语义键，
   * 移除对象身份比较）。 */
  function zuMascotEnvWxRevision() {
    try {
      if (typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.get === "function") {
        var st0 = zuPetClient.get();
        if (st0 && typeof st0.pc4Revision === "number") return st0.pc4Revision;
      }
    } catch (eRv) { }
    return null;
  }

  function zuMascotEnvWxBump() {
    // 语义变化：有效代际立即失效（缓存同拍作废）；节流窗照旧，不立即联网。
    zuMascotEnvFxWxGen += 1;
    zuMascotEnvFxWx = null;
    zuMascotEnvFxWxPlaceKey = null;
  }

  function zuMascotEnvWxSeam(ev) {
    // D+ F11 配置推送接缝：config.changed 帧同步捕获（总拍读终态会漏掉拍间 A→B→A）。
    if (!ev || ev.type !== "config.changed") return;
    var paths = ev.changedPaths;
    if (paths && typeof paths.length === "number") {
      var hit = false;
      for (var i = 0; i < paths.length; i++) {
        if (String(paths[i] || "").indexOf("environment.weather") === 0) { hit = true; break; }
      }
      if (!hit) return;   // 非天气叶子：不动天气代际（不制造无关重取）
    }
    zuMascotEnvWxBump();
  }

  function zuMascotEnvFxFeed() {
    var envWx = null;
    try {
      var envV = (typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.pc4View === "function") ? zuPetClient.pc4View() : null;
      envWx = envV && envV.environment && envV.environment.weather ? envV.environment.weather : null;
    } catch (eWv) { envWx = null; }
    /* v764 天气总开关（默认关）：只有 enabled === true 才放行——scope 否则压 off（env-core 资格
     * 纯函数只认 local|window），feedable 的取数与渲染随之全停；视图缺席 enabled 键按默认关读
     * （引擎读路径已对存量文档补显式值，此兜底只服务测试桩/极端形状）。 */
    var scope = envWx && envWx.enabled === true && (envWx.effectScope === "local" || envWx.effectScope === "window") ? envWx.effectScope : "off";
    var feedable = !!(scope !== "off" && envWx && envWx.consent === true && envWx.city);
    /* PE-011 地点身份键：placeId（对象城市）或城市名（字符串兜底，测试桩/旧视图形状）。 */
    var placeKey = envWx && envWx.city && typeof envWx.city === "object"
      ? String(envWx.city.placeId || "") : String(envWx && envWx.city ? envWx.city : "");
    var n = Date.now();
    var rev = zuMascotEnvWxRevision();
    var fp = scope + "|" + (envWx && envWx.consent === true ? 1 : 0) + "|" + placeKey;
    if (zuMascotEnvFxWxFp !== null && fp !== zuMascotEnvFxWxFp) zuMascotEnvWxBump();   // 接缝漏网的语义变化：拍上兜底失效
    zuMascotEnvFxWxFp = fp;
    zuMascotEnvFxWxCfgRev = rev;
    /* 有效缓存 = 未过期非 stale + 代际/地点仍匹配当前配置；失配即弃（重新可喂时按节流窗重取）。 */
    var cacheFresh = !!(zuMascotEnvFxWx && typeof zuMascotEnvFxWx === "object" &&
      typeof zuMascotEnvFxWx.expiresAt === "number" && n < zuMascotEnvFxWx.expiresAt &&
      zuMascotEnvFxWx.stale !== true);
    var cacheValid = !!(cacheFresh && zuMascotEnvFxWxCacheGen === zuMascotEnvFxWxGen && zuMascotEnvFxWxPlaceKey === placeKey);
    if (!cacheValid && (zuMascotEnvFxWx || zuMascotEnvFxWxPlaceKey)) {
      zuMascotEnvFxWx = null;
      zuMascotEnvFxWxPlaceKey = null;
    }
    if (feedable && typeof zuPetClient !== "undefined" && zuPetClient &&
        typeof zuPetClient.pc4WeatherGet === "function" &&
        (!cacheValid || n >= ((zuMascotEnvFxWx && zuMascotEnvFxWx.expiresAt) || 0) - 60000) &&
        n - zuMascotEnvFxWxAttemptAt >= 60000) {
      zuMascotEnvFxWxAttemptAt = n;
      var mySeq = ++zuMascotEnvFxWxReqSeq;   // D+ 请求序号：发起即取号
      var myGen = zuMascotEnvFxWxGen;
      var myRev = rev;
      var myPlaceKey = placeKey;
      try {
        zuPetClient.pc4WeatherGet({ consent: true, city: envWx.city }, function (r) {
          /* 闸门一：renderer 代际失效（dispose/热重载后旧回包不结算） */
          if (stale()) return;
          /* 闸门二：更新请求已发出——旧回包一律失效（新请求先回/后回同治，无更新结果覆盖） */
          if (mySeq !== zuMascotEnvFxWxReqSeq) return;
          var s = r && r.ok === true && r.snapshot && typeof r.snapshot === "object" ? r.snapshot : null;
          if (!s) return;
          /* 闸门三：落地时重读当前配置——授权/scope/城市仍可喂（scope off/撤权/清城不复活缓存） */
          var curWx = null;
          try {
            var curV = (typeof zuPetClient !== "undefined" && zuPetClient && typeof zuPetClient.pc4View === "function") ? zuPetClient.pc4View() : null;
            curWx = curV && curV.environment && curV.environment.weather ? curV.environment.weather : null;
          } catch (eCur) { curWx = null; }
          var curScope = curWx && curWx.enabled === true && (curWx.effectScope === "local" || curWx.effectScope === "window") ? curWx.effectScope : "off";
          if (!(curScope !== "off" && curWx && curWx.consent === true && curWx.city)) return;
          var curObj = !!(curWx.city && typeof curWx.city === "object");
          var curPid = curObj ? String(curWx.city.placeId || "") : String(curWx.city || "");
          if (curPid !== myPlaceKey) return;
          /* 闸门四：配置代际匹配——撤权重授权/scope off→local/拍间语义变化后旧回包不得过闸 */
          if (myGen !== zuMascotEnvFxWxGen) return;
          /* 闸门五：配置 revision 匹配——在途期间任何配置吸收（含拍间 A→B→A）都使回包失效 */
          var curRev = zuMascotEnvWxRevision();
          if (myRev !== null && curRev !== null && myRev !== curRev) return;
          /* 闸门六：snapshot 地点/纪元自洽（对象城市才有 placeId 可验）、未过期非 stale */
          if (curObj && String(s.placeId || "") !== curPid) return;
          var repEpoch = r && typeof r.placeEpoch === "number" ? r.placeEpoch : null;
          var snapEpoch = typeof s.placeEpoch === "number" ? s.placeEpoch : null;
          if (repEpoch !== null && snapEpoch !== null && repEpoch !== snapEpoch) return;
          if (!(typeof s.expiresAt === "number" && Date.now() < s.expiresAt) || s.stale === true) return;
          zuMascotEnvFxWx = s;
          zuMascotEnvFxWxPlaceKey = myPlaceKey;
          zuMascotEnvFxWxCacheGen = myGen;
        });
      } catch (eWg) { }
    }
    var fresh = !!(zuMascotEnvFxWx && typeof zuMascotEnvFxWx === "object" &&
      typeof zuMascotEnvFxWx.expiresAt === "number" && n < zuMascotEnvFxWx.expiresAt &&
      zuMascotEnvFxWx.stale !== true);
    var valid = !!(fresh && zuMascotEnvFxWxCacheGen === zuMascotEnvFxWxGen && zuMascotEnvFxWxPlaceKey === placeKey);
    /* v768：wxOn=天气效果总开关态——昼夜天象（太阳/月亮）也是天气的一种，
     * 总开关关掉时连天象一并停，由 EnvSceneSync 把 dayNight 维度一并压掉。 */
    return { view: feedable && valid ? zuMascotEnvFxWx : null, scope: scope, wxOn: !!(envWx && envWx.enabled === true) };
  }

  /* 统一场景 reconcile：总拍/Notify 在布局·物理·叠塔完成后调用一次（F06：消费已完成的
   * 真实演员位置）。Surface 生命周期只随真实宿主变化：宿主仍合法→保持（稳态零迁挂）；
   * 宿主退出合法场景（隐藏/空/被 inert 覆盖）且有其它合法舞台→reattach 一次；宿主载体
   * 销毁（重铺/断连，由 PopulateStage/sweep 按「画布随载体销毁」释放）→重挂；无合法场景
   * →停车（不 dispose，update hidden 真 + 无演员不撑区域）。 */
  function zuMascotEnvSceneSync(now, reduced) {
    if (typeof zuThemeEnvOwnsSlot === "function" && zuThemeEnvOwnsSlot()) return;
    if (typeof pc4CreateEnvFx !== "function") return;   // env-fx 分片缺席：空转守卫（不回退本地自绘）
    var wsz = zuMascotWinSize();
    if (wsz.w !== zuMascotEnvWinW || wsz.h !== zuMascotEnvWinH) {
      zuMascotEnvWinW = wsz.w;
      zuMascotEnvWinH = wsz.h;
      zuMascotTbCache.at = 0;   // 窗口尺寸变化：标题栏实测缓存失效重测
    }
    var tb = zuMascotTitlebarH(now);
    var actors = zuMascotEnvSceneActors();
    var feed = zuMascotEnvFxFeed();
    var scope = feed.scope;
    /* —— Surface 宿主维护 —— */
    if (zuMascotEnvFx) {
      var hostRec = zuMascotEnvFxHostRec;
      var hostAlive = !!(hostRec && zuMascotEnvFxHost === hostRec.stage && hostRec.stage && hostRec.stage.isConnected !== false);
      if (hostAlive && !zuMascotStageSceneLegal(hostRec)) {
        // 宿主仍在但退出合法场景：有其它合法舞台即 reattach 一次；无则留驻停车（真实宿主变化才 dispose）
        var tgt = zuMascotEnvPickStageHost();
        if (tgt && tgt.stage !== zuMascotEnvFxHost) {
          var rrs = null;
          try { rrs = zuMascotEnvFx.reattach(tgt.stage); } catch (eRr) { rrs = { ok: false }; }
          if (rrs && rrs.ok !== false) {
            zuMascotEnvFxHost = tgt.stage;
            zuMascotEnvFxHostRec = tgt;
            zuMascotEnvFxRegionLast = undefined;
            zuMascotEnvFxRegionMode = null;
          } else {
            zuMascotEnvFxDispose();
          }
        }
      }
    }
    if (!zuMascotEnvFx) {
      var pick = zuMascotEnvPickStageHost();
      if (pick) {
        if (now < zuMascotEnvFxRetryAt) return;   // 挂载失败（如 layer-busy）：1s 节流重试
        try { zuMascotEnvFx = pc4CreateEnvFx({ hidden: function () { return zuDocHidden() || zuMascotEnvFxInert; } }); } catch (eC) { zuMascotEnvFx = null; }
        if (!zuMascotEnvFx) { zuMascotEnvFxRetryAt = now + 1000; return; }
        var mres = null;
        try { mres = zuMascotEnvFx.mount(pick.stage); } catch (eM) { mres = { ok: false }; }
        if (!mres || mres.ok === false) { zuMascotEnvFxDispose(); zuMascotEnvFxRetryAt = now + 1000; return; }
        zuMascotEnvFxHost = pick.stage;
        zuMascotEnvFxHostRec = pick;
        zuMascotEnvFxRegionLast = undefined;
        zuMascotEnvFxRegionMode = null;
      }
    }
    if (!zuMascotEnvFx) return;
    zuMascotEnvFxInert = !!(zuMascotEnvFxHost && zuMascotInsideInertRoot(zuMascotEnvFxHost));
    /* —— 区域几何：全部合法演员的局部区域，投影到挂载宿主本地坐标（D+ 负坐标合法）——
     * window：合法视口投影（减实测标题栏），不是 56px 舞台/112 横带；
     * local/off-with-free：D+2 G02 每演员独立 216×112 局部矩形（cx±108、feet−104..+8，同
     *   单演员规格；free 零高宿主恒需区域），逐矩形钳视口（不进标题栏、不撑窗外），相交
     *   矩形迭代合并至稳定（重叠区不产双份粒子），按 (x,y) 排序；恰 1 块发单矩形（单演员
     *   逐字节现状），≥2 块发 {regions:[…]}——上限由 fx 侧 regionMax 规整仲裁，收集器不二
     *   次截取；
     * off+composer：复位铺满（QA-P2：昼夜摆件不被钉死在过期演员区域）。 */
    var hostRec2 = zuMascotEnvFxHostRec;
    var hostO = { x: 0, y: 0 };
    if (hostRec2 && !hostRec2.isFree && hostRec2.geo && hostRec2.geo.sr) hostO = hostRec2.geo.sr;
    var hostIsFree = !!(hostRec2 && hostRec2.isFree);
    var reg, useRegion = true;
    if (scope === "window") {
      reg = { x: (0 - hostO.x) || 0, y: tb - hostO.y, w: wsz.w, h: Math.max(0, wsz.h - tb) };
    } else if (hostIsFree || scope === "local") {
      if (actors.length) {
        var mrRects = [];
        for (var i = 0; i < actors.length; i++) {
          var mx0 = Math.max(0, Math.round(actors[i].cx - 108));
          var my0 = Math.max(tb, Math.round(actors[i].feet - 104));
          var mx1 = Math.min(wsz.w, Math.round(actors[i].cx + 108));
          var my1 = Math.min(wsz.h, Math.round(actors[i].feet + 8));
          if (mx1 > mx0 && my1 > my0) mrRects.push({ x: mx0, y: my0, w: mx1 - mx0, h: my1 - my0 });
        }
        mrRects.sort(function (aQ, bQ) { return aQ.x - bQ.x || aQ.y - bQ.y; });
        // 相交（正面积重叠）即并成一块，重扫直至稳定；输出前重排保证 (x,y) 确定性
        for (var mrAgain = true; mrAgain; ) {
          mrAgain = false;
          for (var mrP = 0; mrP < mrRects.length && !mrAgain; mrP++) {
            for (var mrQ = mrP + 1; mrQ < mrRects.length; mrQ++) {
              var mrA = mrRects[mrP], mrB = mrRects[mrQ];
              if (mrA.x < mrB.x + mrB.w && mrB.x < mrA.x + mrA.w && mrA.y < mrB.y + mrB.h && mrB.y < mrA.y + mrA.h) {
                var mrX0 = Math.min(mrA.x, mrB.x), mrY0 = Math.min(mrA.y, mrB.y);
                var mrX1 = Math.max(mrA.x + mrA.w, mrB.x + mrB.w), mrY1 = Math.max(mrA.y + mrA.h, mrB.y + mrB.h);
                mrRects.splice(mrQ, 1);
                mrRects.splice(mrP, 1, { x: mrX0, y: mrY0, w: mrX1 - mrX0, h: mrY1 - mrY0 });
                mrAgain = true;
                break;
              }
            }
          }
        }
        mrRects.sort(function (aQ, bQ) { return aQ.x - bQ.x || aQ.y - bQ.y; });
        if (mrRects.length === 1) {
          reg = { x: mrRects[0].x - hostO.x, y: mrRects[0].y - hostO.y, w: mrRects[0].w, h: mrRects[0].h };
        } else if (mrRects.length > 1) {
          var mrOut = [];
          for (var mrK = 0; mrK < mrRects.length; mrK++) {
            mrOut.push({ x: mrRects[mrK].x - hostO.x, y: mrRects[mrK].y - hostO.y, w: mrRects[mrK].w, h: mrRects[mrK].h });
          }
          reg = { regions: mrOut };
        } else {
          reg = null;   // 全部演员钳出视口/标题栏：等价无区域（停车）
        }
      } else {
        reg = null;   // 无合法演员：区域停车（env 层不撑全窗）
      }
    } else {
      useRegion = false;   // off + composer 宿主：clearRegion 复位铺满（off+free 零高宿主仍需区域）
      reg = null;
    }
    /* D+1 终审 P2-1：每拍无条件下发（fx 同值早退兜幂等）——区域稳定后纯 DPR 变化
     * （跨 DPR 显示器拖窗）也经此通道重算 backing，不再失联到下次区域变化。 */
    try {
      if (!useRegion) { if (zuMascotEnvFx.clearRegion) zuMascotEnvFx.clearRegion(); }
      else if (zuMascotEnvFx.setRegion) zuMascotEnvFx.setRegion(reg);
    } catch (eReg) { }
    zuMascotEnvFxRegionLast = reg;
    zuMascotEnvFxRegionMode = useRegion;
    /* —— 六维喂入（每拍一次，env-fx 逐键值比较）：busy=任一合法舞台任务相位；hidden=无
     * 合法演员或挂载宿主被 inert 覆盖（停车；dayNight 同步关）。 —— */
    var busy = false;
    var busyWalk = function (rec) {
      if (busy || !zuMascotStageSceneLegal(rec)) return;
      if (rec.taskPose && rec.taskPose !== "success" && rec.taskPose !== "error") busy = true;
    };
    if (zuMascotStages) zuMascotStages.forEach(busyWalk);
    busyWalk(zuMascotFreeRec);
    try {
      zuMascotEnvFx.update({
        view: feed.view,
        scope: scope,
        dayNight: zuMascotHabitatEnabled() && actors.length > 0 && feed.wxOn === true,   // v768：昼夜天象同属天气——总开关关则太阳/月亮一并停
        busy: busy,
        reduceMotion: zuMascotSystemReducedMotion(),   // v744/PR864 合流：环境层收真实系统偏好（宠物策略恒 false——zuMascotReducedMotion 收口注释），统一场景层不再消费 reduced 参数
        hidden: actors.length === 0 || zuMascotEnvFxInert
      });
    } catch (eU) { }
  }

  /* D+1 兼容签名：单舞台喂入口已并入统一场景收集器（F03）。参数仅为既有调用方保留——
   * 语义以全窗口场景为准（rec/hiddenStage 不再单独路由；D+0 repro 的「空宿主 dispose+mount
   * 让位」契约由 reattach 承接，见 W2 报告）。 */
  function zuMascotEnvFxSync(rec, reduced, hiddenStage) {
    zuMascotEnvSceneSync(Date.now(), typeof reduced === "boolean" ? reduced : zuMascotReducedMotion());
  }

  function zuMascotRenderStage(rec) {
    if (!rec || !rec.stage) return;
    if (rec.isFree) {
      // 自由舞台的重建走 FreePopulate（PopulateStage 对 free 恒空列表，会清掉 actor）
      if (rec.modeKey !== zuMascotMode() || rec.stageKey !== zuMascotStageKey()) zuMascotFreePopulate(rec);
    } else if (rec.modeKey !== zuMascotMode() || rec.stageKey !== zuMascotStageKey()) {
      zuMascotPopulateStage(rec);
    }
    if (!rec.isFree) zuMascotSyncHabitatEl(rec);
    var now = Date.now(), reduced = zuMascotReducedMotion();
    var liftHidden = zuMascotAdjustStage(rec, now);
    zuMascotCheckPolite(rec.host, rec.stage, liftHidden);   // 几何隐藏时终值 hide 一次成型
    /* D+ F03：环境不再由单舞台渲染拍喂入——统一场景收集器在总拍/Notify 于布局·物理·叠塔
     * 完成后对全窗口 reconcile 一次（RenderStage 无创建/销毁/迁挂环境层的权限）。 */
    var sw = zuMascotStageW(rec);
    if (rec.isFree) {
      // 自由停放（v670 起支持叠塔）：先按支撑对账塔身（塔基保持停放位，无队列地面），再逐演员渲染；
      // 其余钳位已在 FreeTick/拖拽路径完成
      var freeMaxDepth = zuMascotSyncTowerPositions(rec.actors, sw, reduced, rec);
      var freePose2 = rec.taskPose !== "success" && rec.taskPose !== "error" ? rec.taskPose : "";
      for (var f2 = 0; f2 < rec.actors.length; f2++) {
        zuMascotRenderActor(rec, rec.actors[f2], freePose2, now, freeMaxDepth, reduced);
      }
      zuMascotStepChromaFx(rec, rec.actors, sw, now, reduced);
      return;
    }
    if (typeof requestAnimationFrame !== "function") zuMascotStepPhysics(rec.actors, sw, now, 1, rec);
    zuMascotEnforceGroundAndMini(rec.actors, sw, now, reduced, rec);
    var maxDepth = zuMascotSyncTowerPositions(rec.actors, sw, reduced, rec);
    var workPose = rec.taskPose !== "success" && rec.taskPose !== "error" ? rec.taskPose : "";
    for (var i = 0; i < rec.actors.length; i++) {
      zuMascotRenderActor(rec, rec.actors[i], workPose, now, maxDepth, reduced);
    }
    zuMascotStepChromaFx(rec, rec.actors, sw, now, reduced);
    if (rec.habitatCtx && rec.habitat && rec.habWrap) {
      var curHi = (typeof state === "object" && state && typeof state.mascotHabIdx === "number") ? state.mascotHabIdx : zuMascotHabitatIdx;
      var hm = zuMascotResolveHabitatMode(curHi);
      if (rec.habitat.getAttribute("data-habitat") !== hm) {
        var lk = ZU_MASCOT_HAB_LIGHTS[hm] || "";
        if (lk) rec.habWrap.setAttribute("data-hab-light", lk);
        else rec.habWrap.removeAttribute("data-hab-light");
        rec.habitat.setAttribute("data-habitat", hm);
        rec.habWrap.setAttribute("title", zuMascotHabitatTitle(hm));
      }
      zuMascotDrawHabitat(rec.habitatCtx, hm, zuMascotTickIdx);
    }
  }

  function zuMascotSetAllHidden(hidden) {
    // hidden/blur 收口：全部 sprite adapter 统一冻结（吞悬停 dwell、待播庆祝与环视帧），
    // 收尾对账环视监听（不合格即摘 document pointermove / window resize）。
    var now = Date.now();
    var walk = function (rec) {
      if (!rec || !rec.actors) return;
      for (var i = 0; i < rec.actors.length; i++) {
        var ad = rec.actors[i] && rec.actors[i].adapter;
        if (!ad) continue;
        try { ad.setHidden(hidden, now); } catch (e) { }
        if (hidden) {
          try { if (ad.animator && typeof ad.animator.clearGaze === "function") ad.animator.clearGaze(now); } catch (e2) { }
        }
      }
    };
    if (zuMascotStages) zuMascotStages.forEach(walk);
    walk(zuMascotFreeRec);
    walk(zuMascotPreviewRec);
    if (typeof zuPetLookSyncArm === "function") { try { zuPetLookSyncArm(); } catch (e3) { } }
  }

  function zuMascotTick() {
    if (zuMascotTimer) { try { clearTimeout(zuMascotTimer); } catch (eT) { } zuMascotTimer = 0; }
    try {
    zuMascotTickCards = undefined;   // 本拍的问询卡候选：首次用到时取，拍末释放
    if (stale() || (!zuMascotIsEnabled() && !zuMascotPreviewRec)) return;
    if (zuDocHidden()) {
      // 页面隐藏也是拖拽出口：先收口再停拍。
      // 隐藏期间全部 sprite adapter 冻结（吞悬停与待播庆祝），环视对账摘除 document pointermove
      // 与 window resize 监听；恢复可见由 RenderStage 重设 setHidden。
      zuMascotCancelAllDrags(true);
      zuMascotSetAllHidden(true);
      zuMascotPhysDiag(0, 0);   // 隐藏停全部物理：raf/physActive 归零
      zuMascotQuietNext = false;   // 恢复可见由 OnVisible 重新按可见度调度，不沿用隐藏前的静默长拍
      zuMascotTickDebt = 0;        // 在途长拍的欠账一并作废：OnVisible 补拍从基拍起算，首拍不得一次 +10 跳相位
      return;
    }
    zuMascotTickIdx += 1 + zuMascotTickDebt;   // 静默长拍欠账一次补齐，动画相位与墙面时钟对齐
    zuMascotTickDebt = 0;
    if (typeof zuMascotPc4Pump === "function") {
      // PC4 V2 总拍：runtime 泵在宿主既有拍内驱动（08-bridge 经 ZU_MASCOT_PC4_API.setPump 注册）。
      // V1 zuPetBhv.tick 行为总拍已随 V1 分片删除（X14）——这里就是唯一的应用级行为排期拍（X04）。
      try { zuMascotPc4Pump(Date.now()); } catch (ePc4) { }
    }
    zuMascotFactSweep(Date.now());
    zuMascotSleepSweep(Date.now());
    zuMascotMenuYieldSync();   // 菜单让位对账兜底：onClose 钩子未还原的残留（C §5）
    var now = Date.now(), anyRender = false, anyMenuHidden = false;
    if (zuMascotStages && zuMascotIsEnabled()) {
      zuMascotPetWatchStart();   // 能力旗标可能在 Boot 之后到达，这里幂等补启
      zuMascotFreeTick();
      if (zuMascotFreeRec) anyRender = true;
      zuMascotStages.forEach(function (rec, host) {
        if (!host || host.isConnected === false || !rec.stage || rec.stage.isConnected === false) {
          for (var i = 0; i < rec.actors.length; i++) {
            if (rec.actors[i].dragging) zuMascotEndDrag(rec, rec.actors[i], { cancel: true });
            if (rec.actors[i].cleanup) rec.actors[i].cleanup();
          }
          zuMascotRecGeoDispose(rec);   // 几何 observer 随舞台销毁归还（v587 调度预算）
          if (zuMascotEnvFxHost === rec.stage) zuMascotEnvFxDispose();   // X09：宿主舞台销毁即还环境层槽位
          try { if (rec.stage && rec.stage.parentNode) rec.stage.remove(); } catch (e) { }
          zuMascotStages.delete(host);
          zuMascotDiagActors();
          return;
        }
        zuMascotSyncLift(rec, true);   // 升层舞台随宿主摆位／随宿主失效隐藏（总拍＝全量对账：重读宿主矩形、合法性、祖先可见性）
        // 不可见舞台不做整帧渲染（specs/pixel-mascot.md「外层节拍降频」）：可见舞台逐拍整帧不跳拍
        var politeNow = rec.stage.getAttribute && rec.stage.getAttribute("data-polite") === "hide";
        if (politeNow && rec.liftHidden) {
          var gq = rec.geo;
          if ((gq && gq.dirty) || !rec.lastRenderAt || now - rec.lastRenderAt >= ZU_MASCOT_GEO_RECHECK_MS) {
            zuMascotRenderStage(rec);
            rec.lastRenderAt = now;
            anyRender = true;
          }
        } else if (politeNow) {
          // 菜单/问答卡隐藏：每拍只做廉价礼貌复查（无强制布局），恢复可见同一拍整帧；
          // 节拍保持基拍（菜单随时可能关闭），只是整帧渲染跳过
          anyMenuHidden = true;
          zuMascotCheckPolite(rec.host, rec.stage);
          if (rec.stage.getAttribute("data-polite") !== "hide" || !rec.lastRenderAt || now - rec.lastRenderAt >= ZU_MASCOT_GEO_RECHECK_MS) {
            zuMascotRenderStage(rec);
            rec.lastRenderAt = now;
            anyRender = true;
          }
        } else {
          zuMascotRenderStage(rec);
          rec.lastRenderAt = now;
          anyRender = true;
        }
      });
    } else {
      zuMascotFreeTick();   // master 关闭时确保窗口级舞台同步摘除
    }
    if (zuMascotPreviewRec) {
      if (!zuMascotPreviewRec.stage || zuMascotPreviewRec.stage.isConnected === false) {
        zuMascotStopPreview();
      } else {
        zuMascotRenderPreview();
        anyRender = true;
      }
    }
    /* D+ F03/F06：统一场景 reconcile——全部舞台布局/物理/叠塔完成后收集一次（演员位置
     * 已是本拍最终值），场景→区域/资格/天气→一次喂入。 */
    if (zuMascotIsEnabled()) zuMascotEnvSceneSync(now, zuMascotReducedMotion());
    // 拍末对账共享环视追踪（合同 §10.3）：合格 pet 消失即摘监听，重新合格即挂回
    if (zuMascotIsEnabled() && typeof zuPetLookSyncArm === "function") zuPetLookSyncArm();
    zuMascotQuietNext = !anyRender && !anyMenuHidden;   // 全舞台几何隐藏且无预览/自由舞台：下次续约降为 1s 长拍
    } finally {
      zuMascotTickCards = null;   // 拍末释放：总拍外的直调不沿用本拍的候选
      /* AGENTS §4：异常后续帧——体步进抛错也续约，代际更替时停摆 */
      if (!stale()) zuMascotArm();
    }
  }

  function zuMascotWinBlurred() {
    try {
      return typeof document !== "undefined" && typeof document.hasFocus === "function" && !document.hasFocus();
    } catch (e) { return false; }
  }

  function zuMascotArm() {
    var hasWork = (zuMascotIsEnabled() && ((zuMascotStages && zuMascotStages.size) || zuMascotFreeRec)) || zuMascotPreviewRec;
    if (zuMascotTimer || typeof setTimeout !== "function" || !hasWork) return;
    if (zuDocHidden()) return;   /* F-01：隐藏时不续约，切回可见由 onVisibilityResume 补拍重新 arm */
    var delay = zuMascotReducedMotion() ? 500 : (zuMascotWinBlurred() ? 400 : ZU_MASCOT_TICK_MS);
    if (zuMascotQuietNext) {   // 全舞台几何隐藏：外层节拍降为 1s，欠账由下一拍入口补齐 TickIdx
      delay = 10 * ZU_MASCOT_TICK_MS;
      zuMascotTickDebt = 10 - 1;
      zuMascotQuietNext = false;
    }
    zuMascotTimer = setTimeout(zuMascotTick, delay);
    if (zuMascotTimer && typeof zuMascotTimer.unref === "function") zuMascotTimer.unref();
  }

  // 长拍在途时的提前唤醒（RO 失效/事件想让隐藏舞台下一拍就重读整帧）
  function zuMascotNudgeTick() {
    if (zuMascotTimer && zuMascotTickDebt > 0) {
      try { clearTimeout(zuMascotTimer); } catch (eN) { }
      zuMascotTimer = 0;
      zuMascotTickDebt = 0;
    }
    zuMascotArm();
  }

  function zuMascotOnVisible() {
    if (stale() || !zuMascotIsEnabled() && !zuMascotPreviewRec) return;
    zuMascotArm();   // V1 zuPetBhv.hidden 可见性门已随 V1 分片删除（X14）；恢复可见只重武装本侧拍
    zuMascotArmPhys();   // 切回可见：空中/位移中的演员下一帧续跑（ArmPhys 自带 pending 门）
  }

  function zuMascotPopulatePreview(p) {
    if (!p || !p.stage) return;
    for (var i = 0; i < p.actors.length; i++) {
      if (p.actors[i].cleanup) p.actors[i].cleanup();
      try { if (p.actors[i].el && p.actors[i].el.remove) p.actors[i].el.remove(); } catch (e) { }
    }
    p.actors = [];
    p.stage.innerHTML = "";
    p.modeKey = zuMascotMode() + "|" + zuMascotNativeList().join(",") + "|" + zuMascotEnabledCustom().join(",");   // 启用集与原生阵容变化都触发预览重建（v557；原生段同 stageKey 口径，v843）
    // v557 起预览舞台 = 原生阵容 + 已启用第三方宠物（sprite 条目「预览舞台」）：
    // 素材接线与逐帧渲染复用正式舞台的 AttachSprite / RenderSpriteActor；会话任务姿态不属于预览。
    var list = zuMascotNativeList();
    if (!list.length) list = ZU_MASCOT_MODES.quad_crabs;
    for (var j = 0; j < list.length; j++) {
      p.actors.push(zuMascotCreateActor(p, p.stage, list[j], j, list.length));
    }
    var pkeys = zuMascotEnabledCustom();
    if (pkeys.length) {
      var psnap = zuMascotPetSnap(), ppkgs = psnap && psnap.packages;
      for (var k2 = 0; k2 < pkeys.length && p.actors.length < 16; k2++) {
        var pk2 = pkeys[k2], pp2 = null;
        if (ppkgs && ppkgs.length) {
          for (var j2 = 0; j2 < ppkgs.length; j2++) {
            if (ppkgs[j2] && ppkgs[j2].key === pk2) { pp2 = ppkgs[j2]; break; }
          }
        }
        p.actors.push(zuMascotCreateActor(p, p.stage, { kind: "sprite", key: pk2, pkg: pp2, format: pp2 && pp2.format === 1 ? 1 : 2 }, p.actors.length, p.actors.length + 1));
        zuMascotAttachSprite(p, p.actors[p.actors.length - 1]);
      }
    }
  }

  function zuMascotRenderPreview() {
    var p = zuMascotPreviewRec;
    if (!p || !p.stage) return;
    if (p.modeKey !== zuMascotMode() + "|" + zuMascotNativeList().join(",") + "|" + zuMascotEnabledCustom().join(",")) zuMascotPopulatePreview(p);
    var now = Date.now(), basePose = p.pose || "idle", reduced = zuMascotReducedMotion();
    var sw = p.stage.clientWidth || 320;
    if (typeof requestAnimationFrame !== "function") zuMascotStepPhysics(p.actors, sw, now, 1);
    var maxDepth = zuMascotSyncTowerPositions(p.actors, sw, reduced);
    var PPOSE = { thinking: "thinking", typing: "typing", building: "building", compacting: "compacting", error: "failed", "idle-laptop": "typing" };
    for (var i = 0; i < p.actors.length; i++) {
      var a = p.actors[i], pose = basePose, opts = {};
      if (a.entry) {   // v557：第三方在预览里按姿态按钮映射会话状态（其余姿态呈现待机）
        var ph = PPOSE[pose] || "idle";
        if (a.lastPreviewPhase !== ph) {
          a.lastPreviewPhase = ph;
          try { a.adapter.setStatus(ph, null, now); } catch (eSP) { }
        }
        zuMascotRenderSpriteActor(p, a, now, reduced, "show");
        continue;
      }
      if (a.kind === "glm" && (pose === "glmCode" || now < a.glmCodeUntil)) opts.glmCode = true;
      if (pose === "glmCode" && a.kind !== "glm") pose = "idle";
      if (a.kind === "cat" && (pose === "chroma" || maxDepth >= 3 || now < a.chromaUntil)) opts.chroma = true;
      if (!a.dragging && !a.flying && zuMascotStackDepth(a) >= 3) {
        var pHasRider = false;
        for (var pri = 0; pri < p.actors.length; pri++) {
          if (p.actors[pri] && p.actors[pri].stackedOn === a && !p.actors[pri].dragging) { pHasRider = true; break; }
        }
        if (!pHasRider) opts.crown = true;
      }
      if (a.dragging || a.flying) pose = "drag";
      else if (now < a.angryUntil) pose = "angry";
      else if (now < a.tickleUntil) { pose = "tickle"; opts.sym = "heart"; }
      else if (now < a.pokeUntil && a.pokePose) pose = a.pokePose;
      else if (now < a.squashUntil) pose = "squash";
      else if (now < a.happyUntil) { pose = "happy"; opts.sym = "heart"; }
      if (pose === "idle") {
        var mod30 = (zuMascotTickIdx + i * 7) % 30;
        if (mod30 === 18) opts.blink = true;
        else if (mod30 === 10 || mod30 === 11) opts.glance = 1;
        else if (mod30 === 24 || mod30 === 25) opts.glance = -1;
        if (Math.floor((zuMascotTickIdx + i * 3) / 6) % 2) opts.breath = true;
      } else if (pose === "walk" && !a.stackedOn && !reduced) {
        opts.dir = a.dir;
        var maxX = Math.max(40, sw - a.w - 36);
        a.x += a.dir === "right" ? 2 : -2;
        if (a.x >= maxX) { a.x = maxX; a.dir = "left"; }
        else if (a.x <= 0) { a.x = 0; a.dir = "right"; }
        a.el.style.transform = "translate3d(" + a.x + "px,0,0)";
      }
      if (a.ctx) {
        a.ctx.clearRect(0, 0, a.cv.width, a.cv.height);
        zuMascotDraw(a.ctx, a.kind, pose, zuMascotTickIdx + i, opts);
      }
    }
    // X09：预览舞台不再自绘昼夜摆件（EnvFxSync 只服务正式舞台；预览保持静态观感）
  }

  function zuMascotStopPreview() {
    if (!zuMascotPreviewRec) return;
    for (var i = 0; i < zuMascotPreviewRec.actors.length; i++) {
      if (zuMascotPreviewRec.actors[i].cleanup) zuMascotPreviewRec.actors[i].cleanup();
      try { if (zuMascotPreviewRec.actors[i].el && zuMascotPreviewRec.actors[i].el.remove) zuMascotPreviewRec.actors[i].el.remove(); } catch (e) { }
    }
    zuMascotRecGeoDispose(zuMascotPreviewRec);   // 几何 observer 随预览终点归还（v587 调度预算）
    zuMascotPreviewRec = null;
    /* 预览是样式表的借用方：在分区里点「全员休息」后 09 会重新 MountPreview 把样式挂回（样例花名册仍要显示），
     * 面板关闭 / 切离分区走到这里才是预览的终点——功能已关就归还，否则残留一张 style（Windows 真机实证） */
    if (!zuMascotIsEnabled()) zuMascotRemoveStyle();
  }

  function zuMascotMountPreview(stageEl, pose) {
    if (!stageEl || typeof document === "undefined") { zuMascotStopPreview(); return; }
    if (zuMascotPreviewRec && zuMascotPreviewRec.stage === stageEl) {
      if (pose) zuMascotPreviewRec.pose = pose;
      for (var i = 0; i < zuMascotPreviewRec.actors.length; i++) {
        var a = zuMascotPreviewRec.actors[i];
        a.happyUntil = 0; a.squashUntil = 0; a.pokeUntil = 0; a.tickleUntil = 0;
      }
      zuMascotRenderPreview();
      zuMascotArm();
      return;
    }
    zuMascotStopPreview();
    var styleWasMounted = !!(zuMascotStyleEl && zuMascotStyleEl.parentNode);
    zuMascotEnsureStyle();
    var p = { stage: stageEl, actors: [], modeKey: "", pose: pose || "idle", isPreview: true };
    try {
      zuMascotPopulatePreview(p);
      zuMascotPreviewRec = p;
      zuMascotRenderPreview();
    } catch (e) {
      /* 样式表挂在 Rec 赋值之前：建舞台 / 首帧抛错时没有预览记录，StopPreview 的早退永远还不回它。
       * 只归还这一次借来的（进入前样式表不在）；活着的舞台自己挂过样式时不碰，调用方的错误处理不变 */
      /* 已建到一半的 actor 在 window 上挂了指针监听、节点已进预览舞台，而它们的记录随 p 一起被丢弃——就地清掉 */
      for (var fk = 0; fk < p.actors.length; fk++) {
        try { if (p.actors[fk].cleanup) p.actors[fk].cleanup(); } catch (e2) { }
        try { if (p.actors[fk].el && p.actors[fk].el.remove) p.actors[fk].el.remove(); } catch (e3) { }
      }
      /* 摆件与已发布的记录同样不留给面板（清理项与 zuMascotStopPreview 对齐）：首帧抛错时记录已经发布，
       * 不撤回会留下一条空记录让面板开着时的 tick 持续空转 */
      try { if (p.stage && p.stage.parentNode) p.stage.remove(); } catch (e5) { }
      if (zuMascotPreviewRec === p) zuMascotPreviewRec = null;
      if (!styleWasMounted) zuMascotRemoveStyle();
      throw e;
    }
    zuMascotArm();
  }

  function zuMascotTaskPose(stats) {
    if (!stats) return "";
    if (stats.state === "failed" || stats.phase === "error") return "error";
    if (stats.complete) return stats.state === "completedSuccess" ? "success" : "";
    if (stats.isCompact) return "compacting";
    if (stats.phase === "writing") return "typing";
    if (stats.phase === "tool") return "building";
    return "thinking";
  }

  // 宿主原始相位里只取第三方（sprite）宠物需要的两个串：取消 → completedInterrupted
  // （中性：不庆祝、不借失败姿态）；等待确认 → 最后一个活动工具行 pendingApproval（近似投影，多工具并行可能漏）。
  // 08 分片把它放进 meta.rawPhase；其余情况一律空串，原生宠物不读它。
  function zuMascotRawPhaseOf(stats) {
    if (!stats) return "";
    if (stats.complete && stats.state === "completedInterrupted") return "completedInterrupted";
    var rt = stats.runningTool;
    return (!stats.complete && rt && rt.status === "pendingApproval") ? "pendingApproval" : "";
  }

  function zuMascotHostPaneOf(el) {
    try { return el && el.closest ? el.closest("[data-pane-id]") : null; } catch (e) { return null; }
  }

  /* D+ F04：活动会话锚定——优先识别宿主真实 data-focused Pane（宿主 Pane 标记聚焦且活动
   * 元素不属于另一 Pane 即聚焦；Pane 按 [data-pane-id] 元素身份比较，同 sessionId≠同 Pane，
   * focused≠visible 不参与），无 Pane 标记时保留旧回退（活动元素在宿主/输入卡内）。 */
  function zuMascotHostHasFocus(host) {
    try {
      if (!host || typeof document === "undefined" || !document) return false;
      var ae = document.activeElement;
      var hp = zuMascotHostPaneOf(host);
      if (hp && hp.getAttribute) {
        if (hp.getAttribute("data-focused") === "true") {
          if (ae && ae !== document.body && ae !== document.documentElement) {
            var ap = zuMascotHostPaneOf(ae);
            if (ap && ap !== hp) return false;   // 活动元素明确在另一 Pane 内：本 Pane 未聚焦
          }
          return true;
        }
        if (ae && ae !== document.body && ae !== document.documentElement) {
          var ap2 = zuMascotHostPaneOf(ae);
          if (ap2 && ap2 !== hp && ap2.getAttribute && ap2.getAttribute("data-focused") === "true") return false;
        }
      }
      if (!ae || ae === document.body || ae === document.documentElement) return false;
      if (ae === host) return true;
      if (typeof host.contains === "function" && host.contains(ae)) return true;
      var box = typeof host.closest === "function" ? host.closest("[data-testid=\"agent-input-box\"]") : null;
      if (box && typeof box.contains === "function" && box.contains(ae)) return true;
    } catch (e) { }
    return false;
  }

  function zuMascotFreeSlot(rec, sidKey) {
    if (!rec.bySid) rec.bySid = { };
    if (!rec.bySidOrder) rec.bySidOrder = [];
    var slot = rec.bySid[sidKey];
    if (slot) {
      var idx = rec.bySidOrder.indexOf(sidKey);
      if (idx >= 0 && idx < rec.bySidOrder.length - 1) {
        rec.bySidOrder.splice(idx, 1);
        rec.bySidOrder.push(sidKey);
      }
      return slot;
    }
    slot = { taskPose: "", taskPoseSince: 0, sentTurnKey: null, sentSpritePhase: null };
    rec.bySid[sidKey] = slot;
    rec.bySidOrder.push(sidKey);
    while (rec.bySidOrder.length > ZU_MASCOT_FREE_SID_MAX) {
      var evictIdx = 0;
      if (rec.bySidOrder[0] === rec.anchorSid && rec.bySidOrder.length > 1) evictIdx = 1;
      var oldest = rec.bySidOrder.splice(evictIdx, 1)[0];
      delete rec.bySid[oldest];
    }
    return slot;
  }

  // phase 省略表示只挂载，null 表示输入卡已切换会话；meta = {sid, turnId}（specs/pet-library.md §9.3，
  // 08 分片由主 Agent 传入）——缺 turnId 的成功对 sprite 宠不庆祝，原生宠保持既有过渡语义。
  function zuMascotNotify(composer, phase, meta) {
    if (stale() || !zuMascotIsEnabled() || typeof document === "undefined") return;
    var host = zuMascotHostOf(composer);
    if (zuMascotPlacement() === "free") {
      // 自由停放：姿态路由到唯一窗口级舞台；仅在尚无锚定、旧锚定已卸载或本输入卡获得焦点时切换锚定 host，
      // 共享舞台只投射锚定会话姿态，次要分栏仅更新自身 bySid（§9.3/§9.5）。
      if (host && (!zuMascotFreeHost || zuMascotFreeHost.isConnected === false || zuMascotHostHasFocus(host))) {
        zuMascotFreeHost = host;
      }
      var frec = zuMascotFreeEnsure();
      if (frec) {
        var isAnchor = !zuMascotFreeHost || (!!host && host === zuMascotFreeHost);
        var changed = zuMascotApplyPhase(frec, phase, meta, isAnchor);
        if ((changed || isAnchor) && !zuDocHidden()) {
          zuMascotRenderStage(frec);
          zuMascotEnvSceneSync(Date.now(), zuMascotReducedMotion());   // D+ F03：Notify 即时渲后统一 reconcile 一次
        }
      }
      zuMascotArm();
      return;
    }
    if (host) zuMascotFreeHost = host;
    if (!host || !zuMascotStages) return;
    var rec = zuMascotStages.get(host);
    // 升层舞台挂在 body（v850）：入册即有效，不再以「父节点是不是宿主」判重建——否则每次通知都拆台重建
    var needsRender = !rec || !rec.stage || rec.stage.isConnected === false || (!rec.isLifted && rec.stage.parentElement !== host);
    if (needsRender) {
      zuMascotEnsureStyle();
      if (rec) {
        for (var i = 0; i < rec.actors.length; i++) if (rec.actors[i].cleanup) rec.actors[i].cleanup();
        try { if (rec.stage && rec.stage.parentNode) rec.stage.remove(); } catch (e) { }
      }
      rec = zuMascotCreateStage(host);
      zuMascotStages.set(host, rec);
      // CreateStage 内部跑 PopulateStage 时 rec 尚未入表，登记后补一次对账（actorCount/UI 监听才数得全）
      zuMascotDiagActors();
      zuMascotPetUiSync();
    }
    needsRender = zuMascotApplyPhase(rec, phase, meta) || needsRender;
    if (needsRender && !zuDocHidden()) {
      zuMascotRenderStage(rec);
      zuMascotEnvSceneSync(Date.now(), zuMascotReducedMotion());   // D+ F03：Notify 即时渲后统一 reconcile 一次
    }
    zuMascotArm();
  }

  // 相位应用（composer 舞台与自由停放共用）：返回是否需要重渲。
  // 自由停放多分栏/多 goal 共用一个窗口级舞台：按 sid 隔离状态（rec.bySid 有界 32），共享舞台只投射
  // 锚定分栏（projectToStage !== false）的姿态，次要分栏回报仅更新自身 bySid[sid]，不覆盖活跃态或掐断庆祝。
  function zuMascotApplyPhase(rec, phase, meta, projectToStage) {
    if (!rec) return false;
    if (phase === undefined) return false;
    var turnKey = zuMascotTurnKeyOf(meta);
    var isAnchor = !rec.isFree || projectToStage !== false;
    var sidKey = rec.isFree ? ((meta && meta.sid) ? String(meta.sid) : "") : "";
    var slot = rec.isFree ? zuMascotFreeSlot(rec, sidKey) : rec;
    // sprite 宠的相位：宿主原始相位里的取消/等待优先，否则同原生宠的 taskPose
    var spritePhase = (meta && (meta.rawPhase === "completedInterrupted" || meta.rawPhase === "pendingApproval")) ? meta.rawPhase : phase;
    var slotChanged = !(phase === slot.taskPose && turnKey === slot.sentTurnKey);
    var spriteChanged = spritePhase !== slot.sentSpritePhase;
    var anchorSwitched = !!(rec.isFree && isAnchor && rec.anchorSid !== sidKey);
    var prev = slot.taskPose, now = Date.now();
    var turnNew = !!turnKey && !zuMascotTurnWas(turnKey);
    // 前置状态按 sid 记账：只有同 sid 亲历过非错误、非成功的活动态才庆祝（排除同会话 success(T1)->success(T2)）
    var canCelebrate = slotChanged && phase === "success" && prev && prev !== "error" && prev !== "success";
    var celebrate = canCelebrate && (!turnKey || turnNew);   // 同 turnKey 只庆祝一次（账本有界 32）
    if (slotChanged) {
      if (phase === "success" && turnKey) zuMascotTurnRemember(turnKey);
      slot.taskPose = phase || "";
      slot.taskPoseSince = now;
      slot.sentTurnKey = turnKey;
      slot.sentSpritePhase = spritePhase;
    } else if (spriteChanged) {
      slot.sentSpritePhase = spritePhase;
    }
    if (!isAnchor) return false;
    if (rec.isFree) rec.anchorSid = sidKey;
    if (!slotChanged && !anchorSwitched) {
      // 原生宠的相位与轮都没变、只有 sprite 的原始相位变了（等待确认出现/解除、取消）：只更新 sprite，不重跑原生过渡
      if (!spriteChanged) return false;
      rec.sentSpritePhase = spritePhase;
      for (var q = 0; q < rec.actors.length; q++) {
        if (rec.actors[q].adapter) { try { rec.actors[q].adapter.setStatus(spritePhase, turnKey, now); } catch (eQ) { } }
      }
      return true;   // V1 行为相位投影（zuPetBhv.notifyPhase）已随 V1 分片删除（X14）
    }
    rec.taskPose = slot.taskPose;
    rec.taskPoseSince = slot.taskPoseSince;
    rec.sentTurnKey = slot.sentTurnKey;
    rec.sentSpritePhase = slot.sentSpritePhase;
    for (var j = 0; j < rec.actors.length; j++) {
      var a = rec.actors[j];
      if (a.adapter) {
        // sprite：completedInterrupted/pendingApproval 原样透传（animator 自映射 abort/waiting）；
        // 已庆祝过或前置不满足的成功对 sprite 传中性 ""（重挂/重绑/切锚定不补庆祝，§9.3）
        var ph = slot.sentSpritePhase;
        if (ph === "success") ph = (canCelebrate && turnNew && turnKey) ? "success" : "";
        try { a.adapter.setStatus(ph, turnKey, now); } catch (eS) { }
      }
      if (prev === "thinking" || prev === "building" || anchorSwitched) {
        a.thinkingCycle = -1;
        zuMascotStopThinkingMove(a);
      }
      a.lastActiveAt = now;
      if (phase === null || prev === "success" || anchorSwitched) a.happyUntil = 0;
      if (celebrate) {
        a.happyUntil = now + 5200;
        a.sym = "heart";
      }
    }
    return true;   // V1 行为相位投影（zuPetBhv.notifyPhase）已随 V1 分片删除（X14）
  }

  function zuMascotBindInput() {
    if (zuMascotGlobalListeners.length || typeof document === "undefined") return;
    var onInput = function (ev) {
      if (stale() || !zuMascotIsEnabled() || !zuMascotStages) return;
      var now = Date.now();
      var txt = "";
      try { txt = ev && ev.target && (ev.target.textContent || ev.target.value || "") || ""; } catch (e) { }
      var slashPose = "";
      if (/^\/compact\b/i.test(txt.trim())) slashPose = "slashCompact";
      else if (/^\/plan\b/i.test(txt.trim())) slashPose = "slashPlan";
      else if (/^\/goal\b/i.test(txt.trim())) slashPose = "slashGoal";
      else if (/^\/learn\b/i.test(txt.trim())) slashPose = "slashLearnBulb";
      else if (/^\/(team|swarm)\b/i.test(txt.trim())) slashPose = "slashTeam";
      else if (/^\/usage\b/i.test(txt.trim())) slashPose = "music";
      zuMascotStages.forEach(function (rec) {
        for (var i = 0; i < rec.actors.length; i++) {
          var a = rec.actors[i];
          a.lastActiveAt = now;
          if (!zuMascotIsMiniKind(a.kind) && a.kind === "clawd") a.writeUntil = now + 1400;
          if (slashPose) { a.slashPose = slashPose; a.slashUntil = now + 2600; }
        }
      });
    };
    document.addEventListener("input", onInput, true);
    zuMascotGlobalListeners.push([document, "input", onInput, true]);
    var onKeyDown = function (ev) {
      if (stale() || !zuMascotIsEnabled() || !zuMascotStages || !ev) return;
      if (ev.key === "Enter" && !ev.shiftKey) { onInput(ev); return; }
      // 键盘开菜单（B-integration §6）：contextmenu 键 / Shift+F10，仅宠物悬停时消费；门与 T/S 同款。
      if ((ev.key === "ContextMenu" || (ev.key === "F10" && ev.shiftKey)) &&
          !ev.ctrlKey && !ev.altKey && !ev.metaKey && ev.isComposing !== true) {
        var bhvOpen = zuMascotHoverActor && typeof zuMascotHoverActor.menuKeyOpen === "function" ? zuMascotHoverActor.menuKeyOpen : null;
        if (!bhvOpen) return;
        var bhvTm = ev.target;
        if (bhvTm && (bhvTm.tagName === "TEXTAREA" || bhvTm.tagName === "INPUT" || bhvTm.isContentEditable)) return;
        if (zuMascotBhvModalOpen()) return;   // modal 门：设置面板/紧凑弹窗/宠物对话框在场不开
        if (ev.preventDefault) ev.preventDefault();
        if (ev.stopPropagation) ev.stopPropagation();
        try { bhvOpen(); } catch (eMk) { }
        return;
      }
      // Pet 3.0 键盘 T/S（C-integration §6）：仅宠物悬停、非文本输入、无修饰键、非 IME、无 modal；
      // 命中才消费，不 preventDefault、不全局拦截——宿主快捷键与输入法零影响。
      if ((ev.key === "t" || ev.key === "T" || ev.key === "s" || ev.key === "S") &&
          !ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey && ev.isComposing !== true) {
        if (!zuMascotHoverActor) return;
        var bhvT = ev.target;
        if (bhvT && (bhvT.tagName === "TEXTAREA" || bhvT.tagName === "INPUT" || bhvT.isContentEditable)) return;
        if (zuMascotBhvModalOpen()) return;   // modal 门：设置面板/紧凑弹窗/宠物对话框在场不拦
        var bhvPk2 = typeof zuMascotActorPetKey === "function" ? zuMascotActorPetKey(zuMascotHoverActor) : "";
        if (!bhvPk2) return;
        if (ev.key === "s" || ev.key === "S") {
          var bhvAwake = !zuMascotPhysManualAsleep(zuMascotHoverActor);   // PC4：V2 投影优先，回落 V1 门面
          if (bhvAwake && typeof zuMascotCancelAllDrags === "function") { try { zuMascotCancelAllDrags(true); } catch (eCs) { } }
          ZU_MASCOT_PC4_API.requestSleepIntent(bhvPk2, "manual", bhvAwake, "key");   // D §2：入睡先收口手势/飞行
          return;
        }
        /* 和我聊天(T)：与菜单同名动作同义；睡着不聊天（PC4：V1 碎碎念兜底路径已删，X01/X14）。 */
        if (zuMascotPhysManualAsleep(zuMascotHoverActor)) return;
        if (typeof zuPetChat !== "undefined" && zuPetChat && typeof zuPetChat.open === "function") {
          var bhvAnchorT = null;
          try { if (zuMascotHoverActor.el && zuMascotHoverActor.el.getBoundingClientRect) bhvAnchorT = zuMascotHoverActor.el.getBoundingClientRect(); } catch (eAt) { }
          if (!bhvAnchorT) bhvAnchorT = { left: 0, top: 0, width: 0, height: 0 };
          try { zuPetChat.open(bhvPk2, bhvAnchorT); } catch (eCh) { }
          return;
        }
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    zuMascotGlobalListeners.push([document, "keydown", onKeyDown, true]);
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      var onStorage = function (ev) {
        if (stale() || !ev || !ev.key) return;
        if (ev.key === "zusage3.mascotRoster" || ev.key === "zusage3.mascotMode" || ev.key === "zusage3.mascotEnabled" || ev.key === "zusage3.mascotHabitat") {
          try {
            if (ev.key === "zusage3.mascotHabitat" && typeof state === "object" && state) state.mascotHabitat = ev.newValue === "0" ? 0 : 1;
            if (ev.key === "zusage3.mascotEnabled" && typeof state === "object" && state) {
              state.mascotEnabled = zuMascotMasterOf() ? 1 : 0;   // master 派生唯一入口（§5.1）：第三方在场不被另一窗误杀
            }
            if (ev.key === "zusage3.mascotRoster" && ev.newValue && typeof state === "object" && state) {
              var pr = JSON.parse(ev.newValue);
              if (pr && typeof pr === "object") {
                state.mascotRoster = { c: pr.c ? 1 : 0, k: pr.k ? 1 : 0, d: pr.d ? 1 : 0, w: pr.w ? 1 : 0, m: pr.m ? 1 : 0, g: pr.g ? 1 : 0 };
                state.mascotEnabled = zuMascotMasterOf() ? 1 : 0;   // roster 更新后重算 master，含第三方（§5.1）
              }
            }
          } catch (e) { }
          zuMascotSyncEnabled();
        }
      };
      window.addEventListener("storage", onStorage);
      zuMascotGlobalListeners.push([window, "storage", onStorage, false]);
      var onFocus = function () {
        if (stale() || !zuMascotIsEnabled()) return;
        if (zuMascotTimer) { try { clearTimeout(zuMascotTimer); } catch (e) { } zuMascotTimer = 0; }
        if (typeof zuPetLookSyncArm === "function") { try { zuPetLookSyncArm(); } catch (eF) { } }
        zuMascotArm();
      };
      window.addEventListener("focus", onFocus);
      zuMascotGlobalListeners.push([window, "focus", onFocus, false]);
    }
  }

  function zuMascotBoot() {
    // 配置订阅先于总开关门控：master 关闭时也要能收到「启用第三方宠物」的推送并重算 master
    zuMascotPetWatchStart();
    // E 额度门面的主舞台钩子已随 V1 气泡通道删除（PC4：事实气泡按 petKey 经 getStageAnchor 锚定）
    if (!zuMascotIsEnabled() || typeof document === "undefined") return;
    try { zuMascotEnsureStyle(); } catch (e) { }
    zuMascotBindInput();
    if (typeof onVisibilityResume === "function") onVisibilityResume(zuMascotOnVisible, 150);   /* 登记表模块级去重；disposeOverlay 统一清理 */
  }

  // keepWatch=true（SyncEnabled 的关闭分支）：保留配置订阅——master 关闭仍要能被推送唤醒；
  // false（代际 dispose）：订阅、懒挂监听一并归还。
  function zuMascotDisposeCore(keepWatch) {
    if (zuMascotTimer) { try { clearTimeout(zuMascotTimer); } catch (e) { } zuMascotTimer = 0; }
    if (zuMascotPhysRaf && typeof cancelAnimationFrame === "function") { try { cancelAnimationFrame(zuMascotPhysRaf); } catch (e) { } zuMascotPhysRaf = 0; }
    zuMascotPhysLastTs = 0;
    zuMascotPhysLastStepTs = 0;
    zuMascotTickDebt = 0;
    zuMascotQuietNext = false;
    zuMascotCancelAllDrags(true);   // dispose 也是拖拽出口：先统一收口并释放 capture（含飞行落定与弹弓 UI）
    zuMascotPhysDiag(0, 0);
    zuMascotEnvFxDispose();   // X09：代际归还环境层槽位与 rAF
    /* D+ F11：dispose/热重载即结束有效配置代际——旧代际在途回包即使后到也不得过闸复活缓存。 */
    zuMascotEnvFxWx = null;
    zuMascotEnvFxWxPlaceKey = null;
    zuMascotEnvFxWxGen += 1;
    zuMascotEnvFxWxReqSeq += 1;
    zuMascotEnvFxWxFp = null;
    zuMascotEnvFxWxCfgRev = null;
    zuMascotStopPreview();
    for (var i = 0; i < zuMascotGlobalListeners.length; i++) {
      var l = zuMascotGlobalListeners[i];
      try { l[0].removeEventListener(l[1], l[2], l[3]); } catch (e) { }
    }
    zuMascotGlobalListeners = [];
    if (zuMascotStages) {
      zuMascotStages.forEach(function (rec) {
        for (var j = 0; j < rec.actors.length; j++) {
          if (rec.actors[j].cleanup) rec.actors[j].cleanup();   // cleanup 内逐个 adapter.dispose()（解码引用计数释放）
        }
        if (rec.habitatCleanup) rec.habitatCleanup();   // v743：摆件弹簧循环与监听随舞台一并清
        zuMascotRecGeoDispose(rec);   // 几何 observer 随代际归还（v587 调度预算）
        try { if (rec.stage && rec.stage.parentNode) rec.stage.remove(); } catch (e) { }
      });
      zuMascotStages.clear();
    }
    zuMascotFreeRemove();   // 自由停放逐 actor cleanup（window 指针监听、adapter.dispose 释放位图引用）再摘舞台
    try {
      if (typeof document !== "undefined") {
        document.querySelectorAll("." + ZU_MASCOT_STAGE_CLS).forEach(function (el) {
          if (el.getAttribute("data-zusage-mascot-gen") === String(MY_GEN)) el.remove();
        });
      }
    } catch (e) { }
    if (!keepWatch && zuMascotPetUnsub) {
      try { zuMascotPetUnsub(); } catch (e2) { }
      zuMascotPetUnsub = null;
      zuMascotPetWatchOn = false;
    }
    if (!keepWatch) {
      zuMascotFreeHost = null;
      zuMascotFreePosCount = 0;
    }
    zuMascotDiagActors();
    zuMascotPetUiSync();
    // Pet 3.0 生命周期收口（C §7）：行为门面幂等 dispose（泡 DOM/订阅/睡眠态清空，门面自动复活语义使
    // keepWatch 路径同样安全）；悬停/菜单/让位引用一并归还；E 额度钩子由本代-owned 时置回 null。
    zuMascotHoverActor = null;
    if (zuMascotMenuActor && typeof zuPetMenu !== "undefined" && zuPetMenu && typeof zuPetMenu.close === "function") {
      try { zuPetMenu.close(false); } catch (eMd) { }
    }
    zuMascotMenuActor = null;
    zuMascotMenuRec = null;
    zuMascotRemoveStyle();   // V1 行为门面 dispose 已随 V1 分片删除（X14）；V2 表现层由 runtime dispose 收口
  }

  function zuMascotDispose() {
    zuMascotDisposeCore(false);
  }

  function zuMascotSyncEnabled() {
    if (zuMascotIsEnabled()) {
      zuMascotBoot();
      if (zuMascotStages) zuMascotStages.forEach(function (rec) { zuMascotRenderStage(rec); });
      zuMascotFreeTick();   // 自由停放舞台随开关即时挂载/重建（placement 切换不依赖下一次 Notify）
      zuMascotArm();   // 主节拍即时武装：FreeRec 在场而 Stages 为空时也是可工作态（§9.5）
    } else {
      zuMascotDisposeCore(true);   // 配置订阅保留：关掉最后一 pet 后仍要能被「重新启用」推送唤醒
    }
    if (zuMascotPreviewRec) zuMascotRenderPreview();
  }
