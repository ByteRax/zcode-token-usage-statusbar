/* SnowFX 5.2 R2 · 主题预览（手动工具，不进任何测试门禁；scripts/snowfx52_preview.mjs 的 R2 专属后继）。
 *
 * 用实际构建出的主题包（scripts/theme_pkg.py build，不回填工作树）在独立临时 profile 的无头 Chrome 里真实挂载
 * SnowTale：真实 PixiJS（vendored 8.23.0）＋真实 fx 包＋真实 GLSL 雪堆材质，仿 ZCode 工作区 DOM。固定种子
 * （Math.random 换成种子 LCG——包的 rng 取自 Math.random）。
 *
 * 比旧脚本多出来的能力（R2 的 25 个验收场景需要「等到那一刻再截」）：
 *   · 步骤化：每个场景是一串步骤——等若干秒／真实鼠标扫雪（CDP Input.dispatchMouseEvent，走 14 的真实输入通道）／
 *     等到页面里的条件成立（window.__r2.waitUntil，条件里能读 __raxSceneStats() 与 __raxGeometrySnapshot()）；
 *   · 截图时一并落机器可读证据（铲车状态机、雪浪绘制路径、雪檐／雪崩／车辙列表、丘层统计、阶梯档位）；
 *   · 动态取景：场景可按证据里的坐标给 focus（雪檐／雪崩特写跟着对象走）；
 *   · 录屏：--record <秒> 用 Page.startScreencast 收真实渲染帧（本机有 ffmpeg 就编码，否则留 JPEG 帧序列）。
 *
 * 层级声明：这是「Chromium 预览（真实主题包＋WebGL 后端）」，不是 ZCode Electron 真机，也不是隔离世界。
 * 只起独立进程，不读、不写、不连用户正在运行的 Chrome 或 ZCode。零 npm 依赖。
 *
 *   · 性能采样：--perf <秒> 不截图，按 PERF_SCENES（十个负载场景）各跑「预热 10 秒＋采样 N 秒」，页面里逐帧记
 *     requestAnimationFrame 间隔、长任务（PerformanceObserver longtask）、场景帧耗时环（打开 __raxSnowDebug）、上传字节与
 *     JS 堆，输出 p50／p95／p99——基线与 R2 各跑一遍即得对照（同种子、同尺寸、同设置、同输入）。
 *
 * 用法：node scripts/snowfx52r2_preview.mjs --out <目录> [--scene <名>[,<名>...]] [--root <仓库>] [--baseline-root <仓库>]
 *       [--chrome <可执行文件>] [--label <标签>] [--seed <N>] [--record <秒>] [--perf <秒>] [--perf-warmup <秒>] [--list]
 * 每个场景输出 <场景>-<标签>.png 与同名 .json（种子、设置、层级、场景统计、截图那一刻的证据、各步实际耗时）。
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const here = resolve(fileURLToPath(import.meta.url), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback; };
const PY = process.env.ZUSAGE_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
const CHROME = arg('--chrome', process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
const RECORD = Number(arg('--record', '0')) || 0;
const PERF = Number(arg('--perf', '0')) || 0;                      /* >0：性能采样模式 */
const PERF_WARMUP = Number(arg('--perf-warmup', '10')) || 10;
const PROFILE = Number(arg('--profile', '0')) || 0;                  /* >0：性能采样期间同时用 CDP Profiler 采 CPU profile（秒），落 .cpuprofile */
if (!existsSync(CHROME)) { process.stdout.write('没有 Chrome，用 --chrome 指定：' + CHROME + '\n'); process.exit(2); }
let FFMPEG = null;
try { FFMPEG = execFileSync('sh', ['-c', 'command -v ffmpeg || true'], { encoding: 'utf8' }).trim() || null; } catch (e) { FFMPEG = null; }

/* ── 场景：每个是一串步骤 ──
 * 步骤：{ wait: 秒 }、{ sweep: { x0,y0,x1,y1,ms } }（真实鼠标，速度＝行程/时长）、{ until: "表达式", timeout: 秒 }。
 * 表达式在页面里求值，可用：el（挂载后的秒数）、S()（__raxSceneStats 的纯数据拷贝）、G()（__raxGeometrySnapshot）、B(x)
 * （x 处雪面顶 y，取自高度场）。基线（没有 R2 的分片）上条件永远不成立时等满 timeout 再截，标注 fallback。
 * focus：表达式返回 {x,y,w,h}（CSS px）时按它取景（clipScale 放大）。 */
const WIDE = { w: 1440, h: 900, dpr: 2 };
const CARD = { x0: 388, x1: 1052, top: 724 };   // 仿 ZCode 页面里的输入卡片（page.html 的几何：宽 664、离底 28、高 148）
const dune = (side) => (side === 'left' ? { x: 60, x1: 370 } : { x: 1080, x1: 1390 });
/* 真实鼠标扫雪的行程表达式（页面里求值）：在这一侧雪面上方 lift px 的一条横线上从外缘扫到丘脚；
 * B(x) 读该处雪面顶，读不到就贴窗口底上方 20px。ms＝行程时长（毫秒），速度＝行程／时长。 */
const sweepOver = (side, lift, ms) => `(() => { const d = ${JSON.stringify(dune(side))}; const b = B((d.x + d.x1) / 2); const y = (b === null ? 880 : b) - ${lift}; return { x0: d.x, y0: y, x1: d.x1, y1: y, ms: ${ms} }; })()`;
/* 铲雪车场景的设置：关自动清扫、由场景经调试开关 __raxSnowPlow 点名「地面」手动出车（自动清扫在持续降雪下总是先轮到输入框：
   Composer 的 65% 门最后裁决，地面英雄路线在预览里等不到——2026-12-25 复核二实测 400 秒 9 趟全是窗路线）。 */
const PLOW = { autoClear: false, plowSpeed: 1.2 };
const PLOW_AUTO = { autoClear: true, sweepIntervalMin: 1, plowSpeed: 1.2 };   /* 自动清扫（拍输入卡片顶沿那条窗路线） */
/* 维护者本机的真实设置（2026-12-25 真机 theme-config.json 的 snowtale 段原样抄过来，不含任何凭据）：密度 845、风 1、自动铲雪 3 分钟、
   * 圣诞车、铲车速 1.2、最大积雪 48——用户实际看到的就是这一份配置下的画面，缺省设置好看不代表它好看。 */
const USER = { accumulation: true, autoClear: true, bell: false, blizzard: false, buddyElf: 1, buddyGingerbread: 1, buddyPenguin: 1, buddyPolarBear: 1, buddyPuppy: 1,
  buddyReindeer: 1, cornerSnow: true, density: 845, dockSnow: true, flakeSize: 1.65, gifts: true, maxPileDepth: 48, meteors: true, plowSpeed: 1.2, plowStyle: 'christmas',
  santa: true, sleigh: true, sleighIntervalMin: 5, sleighRelease: true, snowballs: true, snowmen: true, sweepIntervalMin: 3, treePlacement: 'both', trees: true,
  wind: 1, windowSnow: true, pointerWindEnabled: true };
const GROUND = "(G().surfaces || []).find((q) => q.role === 'ground').index";   /* 地面面在模拟里的序号（页面里求值） */
/* 铲雪车取景（页面里求值）：跟着铲刃走，竖向按铲车所在承载面的顶沿取（输入卡檐口／地面／胶囊各不同）。 */
/* 承载面的 rect 是「雪能落的那条带」（输入卡的带＝卡片顶沿上方 64px）：带底＝承载线（铲车脚下的雪底），取景以它为基准。 */
const plowFocus = (w, hAbove, h) => `(() => { const p = G().plow; if (!p) return null; const sf = (G().surfaces || []).find((q) => q.index === p.region) || (G().surfaces || [])[p.region];
  const base = sf && sf.rect ? sf.rect.y + sf.rect.height : 860; return { x: Math.max(0, p.front - (p.dir > 0 ? 70 : ${w} - 70)), y: Math.max(0, base - ${hAbove}), w: ${w}, h: ${h} }; })()`;
const SCENES = {
  /* 01–02 完整宽屏 */
  'r2-01-dark-wide': Object.assign({}, WIDE, { theme: 'dark', settings: {}, steps: [{ wait: 40 }] }),
  'r2-02-light-wide': Object.assign({}, WIDE, { theme: 'light', settings: {}, steps: [{ wait: 40 }] }),
  /* 03–04 两侧成熟雪丘特写（同种子同 40 秒：左右对比用同一帧的两块裁剪） */
  'r2-03-left-dune-closeup': Object.assign({}, WIDE, { theme: 'dark', settings: {}, steps: [{ wait: 40 }], clip: [0, 690, 560, 210], clipScale: 2 }),
  'r2-04-right-dune-closeup': Object.assign({}, WIDE, { theme: 'dark', settings: {}, steps: [{ wait: 40 }], clip: [880, 690, 560, 210], clipScale: 2 }),
  /* 05–07 雪檐：长出来 → 快扫开裂 → 坠落 */
  'r2-05-cornice-closeup': Object.assign({}, WIDE, { theme: 'dark', settings: { wind: 0.9 }, steps: [{ until: "(G().cornices || []).length > 0 && G().cornices[0].length > 16", timeout: 150 }   /* 等檐长到 16px 再拍（刚起檐时只有 5–6px，特写里看不出翻卷） */],
    focus: "(() => { const c = (G().cornices || [])[0]; return c ? { x: c.x - 90, y: c.y - 70, w: 180, h: 110 } : null; })()", clipScale: 3 }),
  'r2-06-cornice-cracking': Object.assign({}, WIDE, { theme: 'dark', settings: { wind: 0.9 }, steps: [{ until: "(G().cornices || []).length > 0 && G().cornices[0].length > 16", timeout: 150 }   /* 等檐长到 16px 再拍（刚起檐时只有 5–6px，特写里看不出翻卷） */,
    { sweep: sweepOver('left', 10, 90) }, { until: "G().cornices && G().cornices.some(c => c.state === 'cracking' || c.state === 'stressed' || c.state === 'detaching')", timeout: 4 }],
    focus: "(() => { const c = (G().cornices || []).find(c => c.state !== 'attached') || (G().cornices || [])[0]; return c ? { x: c.x - 90, y: c.y - 70, w: 180, h: 110 } : null; })()", clipScale: 3 }),
  'r2-07-cornice-falling': Object.assign({}, WIDE, { theme: 'dark', settings: { wind: 0.9 }, steps: [{ until: "(G().cornices || []).length > 0 && G().cornices[0].length > 16", timeout: 150 }   /* 等檐长到 16px 再拍（刚起檐时只有 5–6px，特写里看不出翻卷） */,
    { sweep: sweepOver('left', 10, 70) }, { until: "G().cornices && G().cornices.some(c => c.state === 'falling' || c.state === 'breaking')", timeout: 6 }],
    focus: "(() => { const c = (G().cornices || []).find(c => c.state === 'falling' || c.state === 'breaking') || (G().cornices || [])[0]; return c ? { x: c.x - 110, y: c.y - 60, w: 220, h: 150 } : null; })()", clipScale: 3 }),
  /* 08–10 局部雪崩：启动 → 传播 → 稳定（铲车卸雪触发：等 avalanches 出现） */
  'r2-08-avalanche-start': Object.assign({}, WIDE, { theme: 'dark', settings: { autoClear: true, sweepIntervalMin: 1, plowSpeed: 1.6 }, steps: [{ until: "el > 25 && (G().avalanches || []).length > 0", timeout: 240 }],
    focus: "(() => { const a = (G().avalanches || [])[0]; return a ? { x: a.x0 - 80, y: 800, w: (a.x1 - a.x0) + 160, h: 100 } : null; })()", clipScale: 2 }),
  'r2-09-avalanche-slide': Object.assign({}, WIDE, { theme: 'dark', settings: { autoClear: true, sweepIntervalMin: 1, plowSpeed: 1.6 }, steps: [{ until: "el > 25 && (G().avalanches || []).some(a => a.phase === 'slide' && a.age > 0.12)", timeout: 240 }],
    focus: "(() => { const a = (G().avalanches || []).find(a => a.phase === 'slide') || (G().avalanches || [])[0]; return a ? { x: a.x0 - 80, y: 800, w: (a.x1 - a.x0) + 160, h: 100 } : null; })()", clipScale: 2 }),
  'r2-10-avalanche-settled': Object.assign({}, WIDE, { theme: 'dark', settings: { autoClear: true, sweepIntervalMin: 1, plowSpeed: 1.6 }, steps: [{ until: "el > 25 && (window.__r2.avSeen || false) && (G().avalanches || []).every(a => a.phase === 'settle')", timeout: 240 }],
    focus: "(() => { const a = (G().avalanches || [])[0]; return a ? { x: a.x0 - 80, y: 800, w: (a.x1 - a.x0) + 160, h: 100 } : { x: 60, y: 790, w: 360, h: 110 }; })()", clipScale: 2 }),
  /* 11–12 鼠标慢速／快速扫雪 */
  'r2-11-mouse-slow': Object.assign({}, WIDE, { theme: 'dark', settings: {}, steps: [{ wait: 40 }, { sweep: sweepOver('left', 12, 1600) }, { until: "el > 0", timeout: 0.2 }], clip: [0, 690, 560, 210], clipScale: 2 }),
  'r2-12-mouse-fast': Object.assign({}, WIDE, { theme: 'dark', settings: {}, steps: [{ wait: 40 }, { sweep: sweepOver('left', 12, 160) }, { until: "el > 0", timeout: 0.25 }], clip: [0, 690, 560, 210], clipScale: 2 }),
  /* 13–19 铲雪车各阶段（等状态机到位）。地面英雄路线在本预览几何里整段藏在输入卡片后面：丘把卡片两侧的空地占满、车道＝卡片跨度
     （真机 2026-12-23 的车道 575–1722 比卡片宽，右丘脚一段可见），快照会滤掉被控件盖住的车——所以 13–15 只拍得到进场与刚下刀那一段，
     16／17 改拍窗路线，18／19 在这里是兜底截图。 */
  /* SnowFX 5.2 R2 复核二：铲车场景点名「地面路线」（routeClass＝ground：英雄路线、钳进两侧丘区车道、逐趟换向——首趟左→右、
     次趟右→左），由场景经调试开关 __raxSnowPlow 手动出车。旧条件不带路线也不出车，第一个满足状态的多半是输入框顶沿那条窗路线
     （x≈392 卸雪、永远右→左），左／右卸雪与调头永远等不到；r2-13 的「斗载 <60」在预滚后的厚雪上从不成立（一铲就重载）。 */
  'r2-13-plow-cutting': Object.assign({}, WIDE, { theme: 'dark', settings: PLOW, steps: [{ wait: 40 }, { plow: GROUND },
    { until: "el > 0.3 && G().plow && G().plow.routeClass === 'ground' && (G().plow.vm === 'plowing' || G().plow.vm === 'accel' || G().plow.vm === 'heavy') && G().plow.vmT > 0.5", timeout: 60 }], clip: [0, 560, 1440, 340] }),
  'r2-14-plow-heavy-wave': Object.assign({}, WIDE, { theme: 'dark', settings: PLOW, steps: [{ wait: 45 }, { plow: GROUND },
    { until: "G().plow && G().plow.routeClass === 'ground' && (G().plow.vm === 'heavy' || (G().plow.bladeLoad || 0) > 300) && !!(S().wave && S().wave.contours > 0)", timeout: 60 }],
    focus: plowFocus(260, 150, 190), clipScale: 2 }),
  'r2-15-wave-curl-top': Object.assign({}, WIDE, { theme: 'dark', settings: PLOW, steps: [{ wait: 45 }, { plow: GROUND },
    { until: "G().plow && G().plow.routeClass === 'ground' && (G().plow.vm === 'heavy' || (G().plow.bladeLoad || 0) > 350) && S().wave && S().wave.contours >= 2", timeout: 60 }],
    focus: plowFocus(200, 120, 140), clipScale: 3 }),
  /* 16／17 抬斗与卸雪：在本预览几何里地面车道正好等于输入卡片跨度（丘把卡片两侧的空地占满），地面路线卸雪整段藏在卡片后面、
     快照会滤掉被控件盖住的车——这两段改拍输入卡片顶沿那条窗路线（同一套状态机：卸雪→抬斗→驶离），它全程可见。 */
  'r2-16-blade-lifting': Object.assign({}, WIDE, { theme: 'dark', settings: PLOW_AUTO, steps: [{ until: "el > 6 && G().plow && (G().plow.vm === 'lifting' || (G().plow.vm === 'unloading' && G().plow.vmT > 0.45))", timeout: 240 }],
    focus: plowFocus(300, 150, 200), clipScale: 2 }),
  'r2-17-unload-left': Object.assign({}, WIDE, { theme: 'dark', settings: PLOW_AUTO, steps: [{ until: "el > 6 && G().plow && G().plow.vm === 'unloading' && G().plow.vmT > 0.15 && G().plow.vmT < 0.45 && G().plow.dir < 0", timeout: 300 }], clip: [0, 540, 760, 360] }),
  /* 18／19 是地面路线独有的段（右丘脚卸雪、长面倒车）：Chromium 预览里看不到（整段在卡片后面，按超时兜底截图、证据标 fallback），
     真机／隔离实例的目视证据另取（P1-06）。 */
  'r2-18-unload-right': Object.assign({}, WIDE, { theme: 'dark', settings: PLOW, steps: [{ wait: 40 }, { plow: GROUND },
    { until: "G().plow && G().plow.routeClass === 'ground' && G().plow.vm === 'unloading' && G().plow.vmT > 0.15 && G().plow.vmT < 0.45 && G().plow.dir > 0", timeout: 60 }], clip: [680, 540, 760, 360] }),
  'r2-19-reverse-turn': Object.assign({}, WIDE, { theme: 'dark', settings: PLOW, steps: [{ wait: 40 }, { plow: GROUND },
    { until: "G().plow && G().plow.routeClass === 'ground' && (G().plow.vm === 'reversing' || G().plow.vm === 'exiting')", timeout: 60 }], clip: [0, 540, 1440, 360] }),
  /* 20 连续三轮铲雪后的地形（车辙、丘脚变化） */
  'r2-20-after-three-plows': Object.assign({}, WIDE, { theme: 'dark', settings: { autoClear: true, sweepIntervalMin: 1, plowSpeed: 1.8 }, steps: [{ until: "S().frames > 0 && el > 60 && !G().plow && (window.__r2.trips || 0) >= 3", timeout: 420 }], clip: [0, 540, 1440, 360] }),
  /* 21 角色踩入雪面（伙伴在丘上走出的脚印与埋雪） */
  'r2-21-buddy-in-snow': Object.assign({}, WIDE, { theme: 'dark', settings: {}, steps: [{ until: "el > 30 && (G().buddies || []).some(b => b.region === 0 && !b.falling && b.x < 380)", timeout: 120 }],
    focus: "(() => { const b = (G().buddies || []).find(b => b.region === 0 && b.x < 380) || (G().buddies || [])[0]; const y = b ? B(b.x) : 850; return b ? { x: b.x - 80, y: y - 90, w: 160, h: 120 } : null; })()", clipScale: 3 }),
  /* 22 窄屏退化 23 多行输入框 */
  'r2-22-narrow': { w: 760, h: 720, dpr: 2, theme: 'dark', settings: {}, steps: [{ wait: 40 }], clip: [0, 520, 760, 200] },
  'r2-23-multiline-composer': Object.assign({}, WIDE, { theme: 'dark', settings: {}, cardHeight: 300, steps: [{ wait: 40 }], clip: [0, 560, 1440, 340] }),
  /* 24 模型列表弹窗（宿主弹层开着时场景不清空、不重建） */
  'r2-24-model-popup': Object.assign({}, WIDE, { theme: 'dark', settings: {}, steps: [{ wait: 40 }, { popup: true }, { wait: 3 }], clip: [0, 300, 1440, 600] }),
  /* 25 热更新前后（整实例重建前后同一位置）。SnowFX 5.2 R2 复核二：重挂按「宿主重新注入一段包脚本」的方式（每次 mount 重新求值包、
     新闭包），并等新实例真的 ready——旧写法复用同一个包对象且只等 3 秒：在同一个包闭包里起第二个实例时协调器停在 mounting
     （watch_unavailable），基线与 R2 都一样，读到的 pileMode 恒为 null；宿主的真实热更新（dev bounce）走的是重新注入。 */
  'r2-25-hot-reload': Object.assign({}, WIDE, { theme: 'dark', settings: {}, steps: [{ wait: 40 }, { snapshotKey: 'before' }, { remount: true },
    { until: "el > 1.5 && !!window.__raxSceneStats && !!window.__raxThemeDiag && window.__raxThemeDiag().scene === 'ready'", timeout: 40 }],
    clip: [0, 540, 1440, 360] }),
  /* 26／27 维护者本机真实设置下（USER）的自然演进，与点名地面出车的丘区车道 */
  'u01-user-settings': Object.assign({}, WIDE, { theme: 'dark', settings: USER, steps: [{ wait: 60 }], clip: [0, 300, 1440, 600] }),
  'u02-user-settings-ground-plow': Object.assign({}, WIDE, { theme: 'dark', settings: USER, steps: [{ wait: 40 }, { plow: GROUND },
    { until: "G().plow && G().plow.routeClass === 'ground' && (G().plow.vm === 'heavy' || (G().plow.bladeLoad || 0) > 300) && !!(S().wave && S().wave.contours > 0)", timeout: 60 }],
    focus: plowFocus(260, 150, 190), clipScale: 2 }),
  /* ── SnowFX 5.2 R3 · 纯净新雪的补充取景（基线与改动后用同一份脚本渲染：同种子、同几何、同取景）──
   * 05 中央长条（输入卡片底下那条）、06 输入框顶沿近景、07 状态胶囊薄雪（caps＝页面里带一组插件自己的状态胶囊）、
   * 08 雪人体积与接触阴影、13 高密度降雪、14 长时间积雪到最大容量、15 完整窗口＋模型列表。 */
  'r3-05-center-strip': Object.assign({}, WIDE, { theme: 'dark', settings: USER, steps: [{ wait: 60 }], clip: [360, 790, 720, 110], clipScale: 2 }),
  'r3-06-composer-top': Object.assign({}, WIDE, { theme: 'dark', settings: USER, steps: [{ wait: 60 }], clip: [380, 606, 680, 150], clipScale: 2 }),
  'r3-07-capsule-thin': Object.assign({}, WIDE, { theme: 'dark', settings: USER, caps: true, steps: [{ wait: 60 }], clip: [372, 640, 700, 120], clipScale: 2 }),   /* 六枚状态胶囊悬在卡片顶沿上方 6px：每枚是一顶薄雪帽 */
  'r3-08-snowman-contact': Object.assign({}, WIDE, { theme: 'dark', settings: USER, steps: [{ until: "el > 30 && (G().snowmen || []).some(m => { const g = (G().surfaces || []).find(q => q.role === 'ground'); return g && m.region === g.index; })", timeout: 150 }],
    focus: "(() => { const g = (G().surfaces || []).find(q => q.role === 'ground'); const m = (G().snowmen || []).find(x => g && x.region === g.index) || (G().snowmen || [])[0]; return m ? { x: m.x - 70, y: m.bottomY - 96, w: 140, h: 116 } : null; })()", clipScale: 3 }),   /* 地面上的雪人：取景含脚下的接触阴影 */
  'r3-13-heavy-snowfall': Object.assign({}, WIDE, { theme: 'dark', settings: { density: 950, flakeSize: 1.5, wind: 0.7 }, steps: [{ wait: 40 }], clip: [0, 560, 1440, 340] }),
  'r3-14-max-capacity': Object.assign({}, WIDE, { theme: 'dark', settings: USER, steps: [{ wait: 240 }], clip: [0, 560, 1440, 340] }),
  'r3-15-model-popup-wide': Object.assign({}, WIDE, { theme: 'dark', settings: {}, steps: [{ wait: 40 }, { popup: true }, { wait: 3 }] }),
  /* 16／17 GLSL ES 100（WebGL1 回退）的真实渲染：与 ES 300 同种子同取景并排看轮廓与亮度是否一致 */
  'r3-16-es100-left-dune': Object.assign({}, WIDE, { theme: 'dark', settings: {}, gl1: true, steps: [{ wait: 40 }], clip: [0, 690, 560, 210], clipScale: 2 }),
  'r3-17-es100-capsule': Object.assign({}, WIDE, { theme: 'dark', settings: USER, gl1: true, caps: true, steps: [{ wait: 60 }], clip: [372, 640, 700, 120], clipScale: 2 }),
  /* 檐面雪丘上限（2026-12-27）：落满后的稳定形态——卡片顶几分钟就落满，等到落满后截（旧上限 1.6× 时胶囊行两端的自由带会一路长到 60–77px）。 */
  'r3-18-composer-steady': Object.assign({}, WIDE, { theme: 'dark', settings: USER, caps: true, steps: [{ wait: 300 }], clip: [372, 600, 700, 160], clipScale: 2 }),
  /* 浅色主题下远景雪片可见度（2026-12-27「全做」）：维护者真实设置、浅色，与基线雪花着色做同物理对照。 */
  'r3-19-light-user': Object.assign({}, WIDE, { theme: 'light', settings: USER, steps: [{ wait: 40 }] })
};

/* ── 性能采样场景（规范：十个负载场景；5.2 与 R2 同种子同尺寸同设置同输入）── */
const PERF_SCENES = {
  'p01-dark-wide': Object.assign({}, WIDE, { theme: 'dark', settings: {} }),
  'p02-light-wide': Object.assign({}, WIDE, { theme: 'light', settings: {} }),
  'p03-narrow': { w: 760, h: 720, dpr: 2, theme: 'dark', settings: {} },
  'p04-heavy-snowfall': Object.assign({}, WIDE, { theme: 'dark', settings: { density: 950, flakeSize: 1.5, wind: 0.7 } }),
  'p05-plow-heavy': Object.assign({}, WIDE, { theme: 'dark', settings: { autoClear: true, sweepIntervalMin: 1, plowSpeed: 1.6 } }),
  'p06-plow-narrow': { w: 760, h: 720, dpr: 2, theme: 'dark', settings: { autoClear: true, sweepIntervalMin: 1, plowSpeed: 1.6 } },
  'p07-multiline': Object.assign({}, WIDE, { theme: 'dark', settings: {}, cardHeight: 300 }),
  'p08-model-popup': Object.assign({}, WIDE, { theme: 'dark', settings: {}, steps: [{ popup: true }] }),
  'p09-cornice-wind': Object.assign({}, WIDE, { theme: 'dark', settings: { wind: 0.9 } }),
  'p10-dpr1-wide': { w: 1440, h: 900, dpr: 1, theme: 'dark', settings: {} },
  /* 重载：窄窗＋大雪＋大风＋勤出车——密度场雪浪、雪檐、雪崩、卸雪同时活跃（预热要够长，铲车的作业窗才落在采样段里） */
  'p11-max-heavy': { w: 760, h: 720, dpr: 2, theme: 'dark', settings: { density: 950, flakeSize: 1.5, wind: 0.9, autoClear: true, sweepIntervalMin: 1, plowSpeed: 1.6 } }
};

const wantArg = arg('--scene', '') || arg('--list', '');
if (argv.includes('--list')) { process.stdout.write(Object.keys(SCENES).join('\n') + '\n'); process.exit(0); }
const sceneTable = PERF > 0 ? Object.assign({}, SCENES, PERF_SCENES) : SCENES;   /* --perf 模式下两类场景名都能点；不点名就是十个性能场景 */
const wantScenes = (wantArg || Object.keys(PERF > 0 ? PERF_SCENES : SCENES).join(',')).split(',').map((s) => s.trim()).filter(Boolean);
for (const s of wantScenes) if (!sceneTable[s]) { process.stdout.write('未知场景：' + s + '\n'); process.exit(2); }
const SEED = Number(arg('--seed', '520252'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cleanup(dir, proc) {
  if (proc && proc.exitCode === null && proc.signalCode === null) {
    try { proc.kill('SIGKILL'); } catch (e) { }
    await new Promise((r) => { const timer = setTimeout(r, 3000); proc.once('exit', () => { clearTimeout(timer); r(); }); });
  }
  for (let i = 0; i < 3; i++) {
    try { rmSync(dir, { recursive: true, force: true }); return; } catch (e) { await sleep(200); }
  }
  process.stdout.write('  临时目录没删掉（可手动删）：' + dir + '\n');
}

/* 1. 构建（gzip 产物便于 Node 解压），不回填工作树。 */
function build(root) {
  const out = mkdtempSync(join(tmpdir(), 'snowfx52r2-dist-'));
  try {
    execFileSync(PY, ['-B', join(root, 'scripts', 'theme_pkg.py'), 'build', '--root', root, '--out', out, '--no-backfill', '--compression', 'gzip'], { stdio: ['ignore', 'ignore', 'pipe'] });
    const map = JSON.parse(readFileSync(join(out, 'build-map.json'), 'utf8'));
    const pick = (id) => {
      const entry = (map.packages || []).find((p) => p.id === id);
      if (!entry) throw new Error('构建产物缺包 ' + id);
      return gunzipSync(readFileSync(join(out, 'objects', entry.assetName))).toString('utf8');
    };
    return { outDir: out, pixi: pick('pixi'), fx: pick('fx'), schema: pick('snowtale.schema'), snowtale: pick('snowtale') };
  } catch (e) { try { rmSync(out, { recursive: true, force: true }); } catch (e2) { } throw e; }
}

/* 2. 仿 ZCode 工作区的页面：宿主读取器认得的骨架＋真实主题色（取自安装版样式表的语义色）。 */
const THEME_CSS = `
:root { --color-background: #f8f8f8; --color-foreground: oklch(20.5% 0 0); --color-card: #fff; --color-border: #0d0d0d1a; }
html.dark { --color-background: #161616; --color-foreground: oklch(97% 0 0); --color-card: #2b2b2b; --color-border: #ffffff1a; }
html, body { margin: 0; height: 100%; background: var(--color-background); color: var(--color-foreground); font: 14px/1.5 -apple-system, sans-serif; }
#shell { position: fixed; inset: 0; display: flex; flex-direction: column; }
#frame { position: absolute; inset: 0; }
#timeline { position: absolute; left: 0; right: 0; top: 0; bottom: 0; overflow: hidden; }
.msg { margin: 28px auto; width: 46%; padding: 14px 18px; border-radius: 14px; background: var(--color-card); border: 1px solid var(--color-border); }
#dock { position: absolute; left: 0; right: 0; bottom: 28px; display: flex; justify-content: center; }
#card { width: 46%; min-width: 320px; height: 148px; border-radius: 32px; background: var(--color-card); border: 1px solid var(--color-border); box-shadow: 0 12px 40px #0003; }
/* 场景 24：模型列表弹窗的宿主骨架——Radix 锚定弹层壳（主进程 #1063／#1066 的豁免就是认这个壳） */
#popper { position: fixed; left: 980px; top: 420px; width: 264px; height: 320px; background: var(--color-card); border: 1px solid var(--color-border); border-radius: 14px; box-shadow: 0 18px 50px #0008; display: none; }
#popper[open] { display: block; }
#popper .model { padding: 8px 12px; border-radius: 8px; }
#theme-layer { position: fixed; inset: 0; pointer-events: none; z-index: 5; }`;
const PAGE = (scene) => `<!doctype html><html class="${scene.theme}"><head><meta charset="utf-8"><style>${THEME_CSS}</style></head><body>
<div data-root-workspace-surface="interactive" style="position:fixed;inset:0">
  <div data-workspace-shell="true" id="shell"><div data-workspace-conversation-frame="true" id="frame">
    <div data-v4-timeline-scroll="true" id="timeline">
      <div class="msg">帮我看看这段轮询逻辑为什么在高并发下会丢消息？</div>
      <div class="msg">先看队列的进入与取出是不是同一条线程在消费，再看满载时的背压。</div>
      <div data-v4-composer-dock-content="true" id="dock"><div class="chat-composer-input-surface" id="card" data-composer-layout="standard" style="height:${scene.cardHeight || 148}px;${scene.cardWidth ? 'width:' + scene.cardWidth + 'px' : ''}${scene.caps ? ';position:relative' : ''}">${scene.caps
      /* 状态胶囊行（插件自己的状态条）必须是卡片元素的后代：宿主用 composer.querySelectorAll('.zu-caps [data-zu-key]') 找它们，
         每枚胶囊是一个独立承雪面（薄雪 4.5–9.5px），檐面的承载带也被它压到胶囊顶以下（ledgeSky ≤ minCapTop − 28）——胶囊不会被卡片顶沿的厚雪埋掉。 */
      ? '<div class="zu-caps" data-testid="composer-status-row" style="position:absolute;left:28px;bottom:calc(100% + 6px);display:flex;gap:8px">' + [['zu.speed', '速度 9.0/s'], ['zu.turn', '本轮 468 万'], ['zu.win', '5h 21%'], ['zu.files', '17 个文件变更'], ['zu.state', '活跃中 3 · 1'], ['zu.gear', '⚙']].map(([k, t]) => '<span data-zu-key="' + k + '"' + (k === 'zu.gear' ? ' class="zu-gear"' : '') + ' style="display:inline-block;height:22px;line-height:22px;padding:0 12px;border-radius:11px;background:var(--color-card);border:1px solid var(--color-border);color:var(--color-foreground);font-size:12px;white-space:nowrap">' + t + '</span>').join('') + '</div>' : ''}</div></div>
    </div></div></div></div>
<div data-radix-popper-content-wrapper id="popper" role="dialog"><div class="model">GLM-5.4</div><div class="model">GLM-5.4-Air</div><div class="model">加载更多模型…</div></div>
<div id="theme-layer" data-zu-theme-instance="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"></div></body></html>`;

/* 3. 页面控制器：装包、激活、挂载；常驻循环记录每 0.5s 的状态；waitUntil 按条件等；remount／popup 驱动。 */
function pageScript(built, settings, seed, runtime, gl1) {
  const ids = { pixi: 'pixi@' + built.pixi.match(/raxbox-theme-pkg pixi@([\d.]+)/)[1], fx: 'fx@' + built.fx.match(/raxbox-theme-pkg fx@([\d.]+)/)[1],
    schema: 'snowtale.schema@' + built.schema.match(/raxbox-theme-pkg snowtale\.schema@([\d.]+)/)[1] };
  return `(() => {
  let s = ${seed} >>> 0;
  Math.random = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) | 0; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  /* gl1：让 webgl2 上下文拿不到，主题退到 WebGL1——雪堆着色器走 GLSL ES 100 那套文本（真实渲染对照用，不是关 WebGL）。 */
  if (${gl1 ? 'true' : 'false'}) { const origGetContext = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (type) { if (type === 'webgl2') return null; return origGetContext.apply(this, arguments); }; }
  const evalPkg = (text) => new Function('return (' + text + ');')();
  const PIXI = {}; evalPkg(${JSON.stringify(built.pixi)})(() => { throw new Error('pixi has no deps'); }, PIXI);
  /* 主题包每次挂载都重新求值（新包对象、新闭包）——与宿主热更新「重新注入一段包脚本」同路；共用同一个包对象起第二个实例
   * 不是宿主的路径（协调器在同一个闭包里重挂会停在 mounting／watch_unavailable）。 */
  const SNOWTALE_SRC = ${JSON.stringify(built.snowtale)};
  let PKG = null;
  const FX = {}; const SCHEMA = {};
  const require = (id) => {
    if (id === ${JSON.stringify(ids.pixi)}) return Object.freeze(PIXI);
    if (id === ${JSON.stringify(ids.fx)}) return Object.freeze(FX);
    if (id === ${JSON.stringify(ids.schema)}) return Object.freeze(SCHEMA);
    throw new Error(' undeclared dependency: ' + id);
  };
  evalPkg(${JSON.stringify(built.fx)})(require, FX);
  evalPkg(${JSON.stringify(built.schema)})(require, SCHEMA);
  const tokens = { scene: {}, color: {} };
  for (const sheet of document.styleSheets) { try { for (const rule of sheet.cssRules) { if (!rule.selectorText) continue; for (const prop of rule.style) if (prop.startsWith('--color-')) { const key = prop.slice(8); const bucket = /background|foreground|card|border/.test(key) ? 'color' : 'scene'; (tokens[bucket] = tokens[bucket] || {})[key] = rule.style.getPropertyValue(prop).trim(); } } } catch (e) { } }
  const plain = (v) => JSON.parse(JSON.stringify(v, (k, x) => typeof x === 'function' ? undefined : (x instanceof Float64Array || x instanceof Float32Array || x instanceof Uint8Array || x instanceof Int16Array || Array.isArray(x) && x.length > 4000 ? undefined : x)));
  const r2 = window.__r2 = { posts: [], trace: [], mounts: 0, trips: 0, avSeen: false, snapshots: {}, t0: 0, version: null };
  function mount() {
    PKG = {}; evalPkg(SNOWTALE_SRC)(require, PKG); r2.version = PKG.pkg.version;
    /* 每次挂载一组新的 id（32 位十六进制）：实例、nonce、图层——与宿主逐次注入的形态一致 */
    const hex = (n) => (('00000000' + (n >>> 0).toString(16)).slice(-8)).repeat(4);
    const instance = hex(0x11111111 * (r2.mounts + 1)), nonce = hex(0x22222222 * (r2.mounts + 1) + 1);
    /* 主题图层：按本次实例 id 打标（宿主读取器靠 data-zu-theme-instance 找到它） */
    let layer = document.getElementById('theme-layer');
    if (!layer) { layer = document.createElement('div'); layer.id = 'theme-layer'; document.body.appendChild(layer); }
    layer.setAttribute('data-zu-theme-instance', instance);
    const handle = PKG.pkg.activate({ instance, nonce, themeId: 'snowtale', version: PKG.pkg.version, lockDigest: 'c'.repeat(64), lang: 'zh', tokens, post: (m) => { r2.posts.push(String(m.type) + (m.phase ? ':' + m.phase : '') + (m.code ? ':' + m.code : '')); } });
    handle.handle({ __raxTheme: nonce, dir: 'host', instance, type: 'mount', mode: 'live', generation: ++r2.mounts, layer: instance,
      settings: Object.assign({}, SCHEMA.schema.defaults, ${JSON.stringify(settings)}), runtime: ${JSON.stringify(runtime || { quality: 'adaptive' })}, env: { busy: false, mobile: false, panelOpen: false } });
    r2.handle = handle; r2.nonce = nonce; r2.instance = instance; r2.t0 = performance.now();
  }
  mount();
  r2.S = () => { try { const st = window.__raxSceneStats; return st ? plain(st) : null; } catch (e) { return { error: String(e) }; } };
  /* __raxGeometrySnapshot 是 getter（13-engine-bridge expose）：取到的就是快照对象本身，不是函数。 */
  r2.G = () => { try { const g = window.__raxGeometrySnapshot; return g && typeof g === 'object' ? plain(g) : null; } catch (e) { return { error: String(e) }; } };
  /* B(x)：x 处雪面顶（承载面局部 y，取第一个地面面的高度场）；读不到 null */
  r2.B = (x) => { const g = r2.G(); const sf = g && g.surfaces ? g.surfaces.find((q) => q.role === 'ground') : null; if (!sf || !sf.heights || !sf.rect) return null; const r = sf.rect, w = r.width / sf.heights.length, i = Math.floor((x - r.x) / w); return i >= 0 && i < sf.heights.length ? r.y + r.height - sf.heights[i] : null; };
  let lastPlow = false;
  function tick(now) {
    const el = (now - r2.t0) / 1000;
    const g = r2.G();
    if (g && g.plow) { if (!lastPlow) { /* 一趟开始 */ } } else if (lastPlow && el > 6) r2.trips++;
    lastPlow = !!(g && g.plow);
    if (g && g.avalanches && g.avalanches.length) r2.avSeen = true;
    if (now - (r2._last || 0) > 500) { r2._last = now; const d = window.__raxThemeDiag ? window.__raxThemeDiag() : null; r2.trace.push([Math.round(now - r2.t0), d && d.phase, d && d.scene, d && d.sceneReason, d && d.instances, r2.posts.length, document.querySelectorAll('canvas').length]); }
    r2.el = el;
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
  /* waitUntil：条件在页面里用 Function 编译求值（S／G／B／el 是入参），每帧看一次。 */
  r2.waitUntil = (expr, timeoutSec) => new Promise((done) => {
    const f = expr ? new Function('S', 'G', 'B', 'el', 'return !(' + expr + ');') : () => true;
    const start = performance.now();
    const step = () => {
      let stop = false, err = null;
      try { stop = f(r2.S, r2.G, r2.B, (performance.now() - r2.t0) / 1000) === false; } catch (e) { err = String(e); stop = false; }
      if (stop || (performance.now() - start) >= timeoutSec * 1000) done({ ok: stop, err, el: (performance.now() - r2.t0) / 1000 }); else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  r2.focus = (expr) => { try { return expr ? new Function('S', 'G', 'B', 'el', 'return (' + expr + ');')(r2.S, r2.G, r2.B, r2.el) : null; } catch (e) { return { error: String(e) }; } };
  r2.popup = (on) => { const p = document.getElementById('popper'); if (on) p.setAttribute('open', ''); else p.removeAttribute('open'); /* 宿主打开模态弹层时 hideOthers 给弹层以外的节点挂 aria-hidden="true" 并加自己的标记 data-aria-hidden="true"（撤销时一并移除）——主线 #1066／#1067 之后只豁免带标记的那种：
     * 夹具只挂 aria-hidden 不挂标记时，合并树会按「宿主自己藏起来的视图」拆机停画（场景耗时为 null），基线 ac7c5c1a 却照画——那不是 R2 的回退，是夹具不像真机 */ const ws = document.querySelector('[data-root-workspace-surface]'); if (ws) { if (on) { ws.setAttribute('aria-hidden', 'true'); ws.setAttribute('data-aria-hidden', 'true'); } else { ws.removeAttribute('aria-hidden'); ws.removeAttribute('data-aria-hidden'); } } };
  /* 重挂＝宿主热更新：旧实例 dispose → 旧图层整只移除 → 一只带新 instance id 的空图层 → 新包对象激活并 mount。
   * （旧写法按 [data-zu-theme-layer] 移除后想靠 getElementById 找回 #theme-layer——已脱离文档的元素找不到，新实例没有图层，
   *   宿主读取器读不到面、监看立刻停：mounting／watch_unavailable。基线与 R2 都一样，是夹具的锅。） */
  r2.remount = () => {
    try { r2.handle.dispose(); } catch (e) { }
    document.querySelectorAll('[data-zu-theme-layer]').forEach((n) => n.remove());
    const old = document.getElementById('theme-layer'); if (old) old.remove();   /* mount() 会建一只新的并打上新的实例 id */
    mount();
  };
  r2.snapshotKey = (k) => { r2.snapshots[k] = { el: r2.el, stats: r2.S(), geo: r2.G() }; };
  /* 铲车状态时间线（关键帧序列）：每帧看 G().plow，状态／位置（10px 档）／方向变了才记一行；持续 seconds 秒后返回。 */
  r2.timeline = (seconds) => new Promise((done) => {
    const out = []; const t0 = performance.now(); let last = "";
    const tick = () => {
      const g = r2.G(), p = g && g.plow;
      const key = p ? [p.vm, Math.round(p.x / 10), p.dir, Math.round((p.bladeLoad || 0) / 200)].join("|") : "none";
      if (key !== last) { last = key; out.push(Object.assign({ t: +((performance.now() - t0) / 1000).toFixed(2) }, p ? { vm: p.vm, vmT: +p.vmT.toFixed(2), x: +p.x.toFixed(0), dir: p.dir, route: p.routeClass, load: Math.round(p.bladeLoad || 0), waveMass: Math.round(p.waveMass || 0) } : {})); }
      if (performance.now() - t0 < seconds * 1000) requestAnimationFrame(tick); else done(out);
    };
    requestAnimationFrame(tick);
  });
  /* 性能采样：逐帧 rAF 间隔、长任务、场景帧耗时环（调试开关）、上传字节与堆。 */
  r2.perfStart = () => {
    const p = r2.perf = { ints: [], longTasks: 0, longMs: 0, cost: [], ltErr: null, t0: performance.now() };
    try { window.__raxSnowDebug = true; } catch (e) { p.dbgErr = String(e); }
    try { r2._lt = new PerformanceObserver((list) => { for (const e of list.getEntries()) { p.longTasks++; p.longMs += e.duration; } }); r2._lt.observe({ entryTypes: ['longtask'] }); } catch (e) { p.ltErr = String(e); }
    let last = performance.now();
    const tick = (now) => { p.ints.push(now - last); last = now;
      /* __raxSceneStats 是 getter（13-engine-bridge expose）：读到的就是统计对象本身，不是函数 */
      let s = null; try { s = window.__raxSceneStats || null; } catch (e) { s = null; }
      /* 场景帧耗时：42 的 getStats().debug.frameCostMs（上一帧渲染＋同步的墙钟耗时，调试开关打开后才带）；每帧的 rAF 读一次会重复读到同一帧的值，
       * 按「值变了才记」去重（同一帧里场景自己还没画时读到的还是上一帧的数）。 */
      if (s && s.debug && Number.isFinite(s.debug.frameCostMs) && (p.lastFrames === undefined || s.frames !== p.lastFrames)) { p.cost.push(s.debug.frameCostMs); p.lastFrames = s.frames; }
      requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  };
  const q = (arr, k) => { if (!arr || !arr.length) return null; const a = arr.slice().sort((x, y) => x - y); return +a[Math.min(a.length - 1, Math.floor(a.length * k))].toFixed(2); };
  r2.perfStop = () => {
    const p = r2.perf; if (!p) return null;
    try { if (r2._lt) r2._lt.disconnect(); } catch (e) { }
    const s = r2.S() || {};
    const wave = s.wave || {}, dune = s.duneLayers || {};
    return { seconds: +((performance.now() - p.t0) / 1000).toFixed(2), frames: p.ints.length,
      int: { p50: q(p.ints, 0.5), p95: q(p.ints, 0.95), p99: q(p.ints, 0.99), max: q(p.ints, 1), over34: p.ints.filter((v) => v > 34).length, over50: p.ints.filter((v) => v > 50).length },
      cost: { p50: q(p.cost, 0.5), p95: q(p.cost, 0.95), p99: q(p.cost, 0.99), max: q(p.cost, 1), n: p.cost.length },
      longTasks: p.longTasks, longMs: +p.longMs.toFixed(1), ltErr: p.ltErr,
      uploads: { pileBytes: s.pileUploadBytes || 0, pileUploads: s.pileUploads || 0, waveBytes: wave.uploadBytes || 0, duneBytes: dune.uploadBytes || 0, duneUploads: dune.uploads || 0 },
      qualityTier: s.qualityTier, visibleFlakes: s.visibleFlakes, framesRendered: s.frames, debug: s.debug || null,
      heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null,
      gl: s.debug && s.debug.gl ? s.debug.gl : null, flakeBatch: s.debug && s.debug.flakeBatch ? { instances: s.debug.flakeBatch.instances, bytes: s.debug.flakeBatch.bytes, uploads: s.debug.flakeBatch.uploads } : null,
      computeBackend: s.debug ? s.debug.computeBackend : null, gpuAvailable: s.debug ? s.debug.gpuAvailable : null, nodes: (s.pileMesh && s.pileMesh.nodes) || null, vertices: (s.pileMesh && s.pileMesh.vertices) || null };
  };
  r2.result = () => ({ version: r2.version, posts: r2.posts, trace: r2.trace, mounts: r2.mounts, trips: r2.trips, stats: r2.S(), geo: r2.G(), snapshots: r2.snapshots, webgl: !!document.createElement('canvas').getContext('webgl2') });
  return { version: r2.version, posts: r2.posts.slice(), trace: r2.trace.slice() };
})()`;
}

/* 4. CDP 小客户端 */
async function connect(port) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let seq = 0; const pending = new Map(); const logs = []; const frames = []; const events = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === 'Log.entryAdded') logs.push(m.params.entry.level + ': ' + m.params.entry.text);
    if (m.method === 'Runtime.exceptionThrown') logs.push('exception: ' + (m.params.exceptionDetails.exception && m.params.exceptionDetails.exception.description || m.params.exceptionDetails.text));
    if (m.method === 'Page.screencastFrame') { frames.push({ t: m.params.metadata.timestamp, data: m.params.data }); events.push({ id: m.sessionId, ack: m.params.sessionId }); }
  };
  const send = (method, params = {}) => new Promise((r) => { const i = ++seq; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const flushAcks = async () => { for (const ev of events.splice(0)) await send('Page.screencastFrameAck', { sessionId: ev.ack }); };
  return { send, logs, frames, flushAcks, close: () => ws.close() };
}
async function evaluate(cdp, expression) {
  const reply = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (reply.result && reply.result.exceptionDetails) throw new Error('页面异常：' + JSON.stringify(reply.result.exceptionDetails).slice(0, 600));
  return reply.result && reply.result.result ? reply.result.result.value : undefined;
}
/* 真实鼠标扫雪：CDP 的 Input.dispatchMouseEvent（可信事件，命中真实元素），速度＝行程／时长 */
async function sweep(cdp, s) {
  const n = Math.max(2, Math.round(s.ms / 12)), t0 = Date.now();
  for (let i = 0; i <= n; i++) {
    const u = i / n, x = s.x0 + (s.x1 - s.x0) * u, y = s.y0 + (s.y1 - s.y0) * u;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
    const due = t0 + s.ms * u; const wait = due - Date.now();
    if (wait > 2) await sleep(wait);
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: s.x1 + 4, y: s.y1 - 60, button: 'none', buttons: 0 });   /* 离开雪面：指针风不残留 */
  return { ms: Date.now() - t0, px: Math.hypot(s.x1 - s.x0, s.y1 - s.y0) };
}

async function perfMetrics(cdp) {
  const reply = await cdp.send('Performance.getMetrics');
  const m = {};
  for (const row of (reply.result && reply.result.metrics) || []) m[row.name] = row.value;
  return m;
}
let failed = false;
const outDir = resolve(arg('--out', 'evidence/snowfx52r2/preview'));
mkdirSync(outDir, { recursive: true });
const targets = [{ label: arg('--label', 'snowfx52r2'), root: resolve(arg('--root', resolve(here, '..'))) }];
const baseline = arg('--baseline-root', null);
if (baseline) targets.unshift({ label: 'baseline', root: resolve(baseline) });
for (const t of targets) {
  const built = build(t.root);
  try {
    for (const name of wantScenes) {
      const scene = sceneTable[name];
      const profile = mkdtempSync(join(tmpdir(), 'snowfx52r2-profile-'));
      let proc = null, cdp = null;
      try {
        const html = join(profile, 'page.html');
        writeFileSync(html, PAGE(scene));
        proc = spawn(CHROME, ['--headless=new', `--user-data-dir=${join(profile, 'p')}`, '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
          '--hide-scrollbars', '--mute-audio', '--window-size=' + scene.w + ',' + scene.h,
          /* 性能采样要稳态帧率：关掉后台节流／遮挡判定（无头窗口会被当成不可见而把 rAF 掐到个位数） */
          '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
          '--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling', 'about:blank'], { stdio: 'ignore' });
        let port = null;
        for (let i = 0; i < 200 && !port; i++) { try { port = readFileSync(join(profile, 'p', 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch (e) { await sleep(100); } }
        if (!port) throw new Error('Chrome 没有打开调试端口');
        cdp = await connect(port);
        await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Log.enable');
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: scene.w, height: scene.h, deviceScaleFactor: scene.dpr, mobile: false });
        await cdp.send('Page.navigate', { url: 'file://' + html });
        await sleep(400);
        await evaluate(cdp, pageScript(built, scene.settings, SEED, scene.runtime, scene.gl1));
        if (PERF > 0) {
          /* 性能采样：先走场景自带的步骤（弹窗等），预热后采样 N 秒。 */
          for (const st of scene.steps || []) { if (st.popup) { await evaluate(cdp, 'window.__r2.popup(true)'); } }
          await sleep(PERF_WARMUP * 1000);
          await evaluate(cdp, 'window.__r2.perfStart()');
          /* 主线程 CPU 时间走 CDP Performance.getMetrics（浏览器进程侧计时，不受页面 performance.now 的 0.1ms 刻度限制）：
           * TaskDuration 是渲染进程主线程全部任务的累计秒数——同窗口前后各读一次，差值／墙钟＝主线程占用率，差值／帧数＝每帧毫秒。 */
          await cdp.send('Performance.enable');
          const m0 = await perfMetrics(cdp);
          if (PROFILE > 0) {
            await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start');
            await sleep(PROFILE * 1000);
            const prof = await cdp.send('Profiler.stop');
            writeFileSync(join(outDir, name + '-' + t.label + '.cpuprofile'), JSON.stringify(prof.result.profile));
            await cdp.send('Profiler.disable');
            process.stdout.write('profile  ' + name + '-' + t.label + ' → ' + name + '-' + t.label + '.cpuprofile\n');
          }
          await sleep(Math.max(0, PERF - PROFILE) * 1000);
          const perf = await evaluate(cdp, 'window.__r2.perfStop()');
          const m1 = await perfMetrics(cdp);
          perf.cpu = { wall: +(m1.Timestamp - m0.Timestamp).toFixed(3), task: +(m1.TaskDuration - m0.TaskDuration).toFixed(5), script: +(m1.ScriptDuration - m0.ScriptDuration).toFixed(5),
            layout: +(m1.LayoutDuration - m0.LayoutDuration).toFixed(5), style: +(m1.RecalcStyleDuration - m0.RecalcStyleDuration).toFixed(5) };
          perf.cpu.taskPct = +(perf.cpu.task / Math.max(1e-9, perf.cpu.wall) * 100).toFixed(2);
          perf.cpu.taskMsPerFrame = +(perf.cpu.task * 1000 / Math.max(1, perf.frames)).toFixed(3);
          perf.cpu.scriptMsPerFrame = +(perf.cpu.script * 1000 / Math.max(1, perf.frames)).toFixed(3);
          const meta = { label: t.label, scene: name, seed: SEED, viewport: [scene.w, scene.h], dpr: scene.dpr, theme: scene.theme, settings: scene.settings, perf };
          writeFileSync(join(outDir, name + '-' + t.label + '.perf.json'), JSON.stringify(meta, null, 1));
          process.stdout.write('性能  ' + name + '-' + t.label + '  帧 ' + perf.frames + '/' + perf.seconds + 's  间隔 p50 ' + perf.int.p50 + ' p95 ' + perf.int.p95 + ' p99 ' + perf.int.p99 + ' max ' + perf.int.max + '  >34ms ' + perf.int.over34 + ' >50ms ' + perf.int.over50 +
            '  主线程 ' + perf.cpu.taskPct + '%（' + perf.cpu.taskMsPerFrame + 'ms/帧，脚本 ' + perf.cpu.scriptMsPerFrame + '）' +
            '  场景耗时 p50 ' + perf.cost.p50 + ' p95 ' + perf.cost.p95 + ' p99 ' + perf.cost.p99 + '  长任务 ' + perf.longTasks + '/' + perf.longMs + 'ms  上传 ' + JSON.stringify(perf.uploads) + '  档位 ' + perf.qualityTier + '  堆 ' + perf.heapMB + 'MB\n');
          continue;
        }
        const steps = [];
        for (const st of scene.steps || [{ wait: 3 }]) {
          const at = Date.now();
          if (st.wait) { await sleep(st.wait * 1000); steps.push({ wait: st.wait }); }
          else if (st.sweep) {
            const s = await evaluate(cdp, 'window.__r2.focus(' + JSON.stringify(st.sweep) + ')');
            if (s && Number.isFinite(s.x0)) steps.push({ sweep: s, actual: await sweep(cdp, s) }); else steps.push({ sweep: '坐标不可用', s });
          } else if (st.until) {
            const r = await evaluate(cdp, 'window.__r2.waitUntil(' + JSON.stringify(st.until) + ',' + (st.timeout || 30) + ')');
            steps.push({ until: st.until, ok: r.ok, waited: +r.el.toFixed(2), err: r.err || undefined, fallback: !r.ok });
          } else if (st.popup) { await evaluate(cdp, 'window.__r2.popup(true)'); steps.push({ popup: true }); }
          else if (st.remount) { await evaluate(cdp, 'window.__r2.remount()'); steps.push({ remount: true }); }
          else if (st.plow !== undefined) {
            /* 点名出车：请求可能被拒（上一趟还没收场），每 2 秒重发直到快照里出现这趟车（上限 90 秒）。 */
            const region = await evaluate(cdp, 'window.__r2.focus(' + JSON.stringify(st.plow) + ')');
            /* 基线包没有这个调试开关（13 的 __raxSnowPlow 是 R2 加的）：不白等，记一笔 */
            /* 这个开关是只写存取器（没有 getter），typeof 恒为 "undefined"——按属性描述符里有没有 set 判在不在 */
          if (!(await evaluate(cdp, "!!(Object.getOwnPropertyDescriptor(window, '__raxSnowPlow') || {}).set"))) { steps.push({ plow: region, unsupported: true }); continue; }
            const t0 = Date.now(); let seen = false;
            while (Date.now() - t0 < 90000) {
              await evaluate(cdp, 'void (window.__raxSnowPlow = ' + Number(region) + ')');
              for (let k = 0; k < 8 && Date.now() - t0 < 90000; k++) { await sleep(250); if (await evaluate(cdp, '!!(window.__r2.G() && window.__r2.G().plow)')) { seen = true; break; } }
              if (seen) break;
            }
            steps.push({ plow: region, appeared: seen, waited: +((Date.now() - t0) / 1000).toFixed(1) });
          }
          else if (st.timeline) { steps.push({ timeline: await evaluate(cdp, 'window.__r2.timeline(' + Number(st.timeline) + ')') }); }
          else if (st.probe) { steps.push({ probe: st.probe, value: await evaluate(cdp, 'window.__r2.focus(' + JSON.stringify(st.probe) + ')') }); }
          else if (st.snapshotKey) { await evaluate(cdp, 'window.__r2.snapshotKey(' + JSON.stringify(st.snapshotKey) + ')'); steps.push({ snapshotKey: st.snapshotKey }); }
          st.ms = Date.now() - at;
        }
        /* 录屏（条件允许时）：收 RECORD 秒真实渲染帧 */
        let record = null;
        if (RECORD > 0) {
          await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 82, everyNthFrame: 1 });
          const end = Date.now() + RECORD * 1000;
          while (Date.now() < end) { await cdp.flushAcks(); await sleep(100); }
          await cdp.send('Page.stopScreencast'); await cdp.flushAcks();
          const dir = join(outDir, name + '-' + t.label + '-frames'); mkdirSync(dir, { recursive: true });
          cdp.frames.forEach((f, i) => writeFileSync(join(dir, String(i).padStart(5, '0') + '.jpg'), Buffer.from(f.data, 'base64')));
          const ts = cdp.frames.map((f) => f.t);
          record = { frames: cdp.frames.length, seconds: +(ts[ts.length - 1] - ts[0]).toFixed(2), dir };
          if (FFMPEG && cdp.frames.length > 2) {
            const out = join(outDir, name + '-' + t.label + '.mp4');
            try { execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-framerate', String(Math.round(cdp.frames.length / Math.max(0.1, record.seconds))), '-i', join(dir, '%05d.jpg'), '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-crf', '20', out]); record.video = out; } catch (e) { record.videoError = String(e).slice(0, 200); }
          }
        }
        const result = await evaluate(cdp, 'window.__r2.result()');
        let clip = scene.clip ? { x: scene.clip[0], y: scene.clip[1], width: scene.clip[2], height: scene.clip[3], scale: scene.clipScale || 1 } : null;
        if (scene.focus) {
          const f = await evaluate(cdp, 'window.__r2.focus(' + JSON.stringify(scene.focus) + ')');
          if (f && Number.isFinite(f.x)) clip = { x: Math.max(0, f.x), y: Math.max(0, f.y), width: f.w, height: f.h, scale: scene.clipScale || 2 };
        }
        const shot = await cdp.send('Page.captureScreenshot', clip ? { format: 'png', clip } : { format: 'png' });
        const file = join(outDir, name + '-' + t.label + '.png');
        writeFileSync(file, Buffer.from(shot.result.data, 'base64'));
        const geo = result.geo || {};
        const ev = { plow: geo.plow ? { vm: geo.plow.vm, vmT: +(geo.plow.vmT || 0).toFixed(3), bladeLoad: +(geo.plow.bladeLoad || 0).toFixed(1), x: +geo.plow.x.toFixed(1), dir: geo.plow.dir, routeClass: geo.plow.routeClass } : null,
          wave: result.stats && result.stats.wave ? result.stats.wave : null, mpmVisible: result.stats ? result.stats.mpmVisible : undefined,
          cornices: (geo.cornices || []).length, avalanches: (geo.avalanches || []).map((a) => a.phase + '@' + a.x0.toFixed(0) + '-' + a.x1.toFixed(0)), ruts: (geo.ruts || []).length,
          duneLayers: result.stats ? result.stats.duneLayers : undefined, qualityTier: result.stats ? result.stats.qualityTier : undefined, pileMode: result.stats ? result.stats.pileMode : null,
          trips: result.trips, mounts: result.mounts, frames: result.stats ? result.stats.frames : undefined };
        const meta = { label: t.label, scene: name, seed: SEED, layer: scene.layer || 'chromium-preview-real-pack-webgl', viewport: [scene.w, scene.h], dpr: scene.dpr, theme: scene.theme, settings: scene.settings,
          runtime: scene.runtime || { quality: 'adaptive' }, clip, steps, evidence: ev, result, logs: cdp.logs.slice(-10) };
        writeFileSync(file.replace(/\.png$/, '.json'), JSON.stringify(meta, null, 1));
        const ok = ev.pileMode === 'mesh-glsl';
        const fellBack = steps.some((s) => s.fallback);
        process.stdout.write((!ok ? '失败  ' : '完成  ') + name + '-' + t.label + (!ok ? '  雪堆没走 GLSL 网格：pileMode=' + ev.pileMode : '  版本 ' + result.version + '  ' + ev.pileMode + (fellBack ? '  [条件未等到，按超时截图]' : '') +
          (ev.plow ? '  铲车 ' + ev.plow.vm + ' 载 ' + ev.plow.bladeLoad : '') + (ev.wave ? '  雪浪 ' + JSON.stringify(ev.wave) : '') + (ev.cornices ? '  雪檐×' + ev.cornices : '') + (ev.avalanches.length ? '  雪崩 ' + ev.avalanches.join(',') : '') + (ev.ruts ? '  车辙×' + ev.ruts : '') +
          (record ? '  录屏 ' + record.frames + ' 帧/' + record.seconds + 's' + (record.video ? ' → ' + record.video : '') : '')) + '\n');
        if (!ok) failed = true;
      } catch (e) {
        failed = true;
        process.stdout.write('异常  ' + name + '-' + t.label + '  ' + String(e && e.message || e).slice(0, 300) + '\n');
      } finally { if (cdp) cdp.close(); await cleanup(profile, proc); }
    }
  } finally { await cleanup(built.outDir, null); }
}
process.stdout.write('截图写入 ' + outDir + '\n层级：Chromium 预览（实际构建的主题包＋真实 PixiJS WebGL）；不是 ZCode Electron 真机。\n');
process.exit(failed ? 1 : 0);
