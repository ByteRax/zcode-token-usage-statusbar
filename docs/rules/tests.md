# 测试与实机验证方法
测试触发口径见 `AGENTS.md` 与 `specs/dev-loop-speed.md`（经 `python3 -B scripts/check_all.py --quick`／`--dev`／`--gate`／`--full --fresh` 执行，`--plan --phase` 预览）；发版全量与视觉合同验收见 `docs/rules/aqe-zero-waste.md`，宿主沙箱测试见 [tests/README.md](../../tests/README.md)。本文只写方法论与替身陷阱；机械约定由 `scripts/check_conventions.py` 执行。纪律：失败→定位根因→修复→重测；禁带红完成；修不了如实报告。

## 1. 运行约定
- 夹具清洗 env 要透传 `ELECTRON_RUN_AS_NODE`，否则替身以客户端身份启动后静默退出、用例假红。
- node_repl 类 VM 裁剪 `fetch`/`WebSocket`：CDP/HTTP 探针写独立 `.mjs`，用 Electron 的 Node 跑。
- Git Bash 会改写以 `/` 开头的参数与 `git <rev>:<path>` 语法：grep 模式去前导斜杠或设 `MSYS_NO_PATHCONV=1`。
- `sync_plugin.py` 报 `WinError 1224`＝杀软瞬时映射插件副本，原样重试一次即过。
- 跑全量基线期间冻结对被测树的编辑，否则 discover 撞中间态文件报假失败。
- `node --check` 不认非 .js 后缀：语法预检前先落成 .js。
- 外部 PR 验证克隆到非 C 盘：Python 把 /tmp 解析成 C:\tmp，成批 ENOENT 假红。
- 净化 env 的子进程把 HOME 与 USERPROFILE 一并指向夹具（Windows Path.home() 只认 USERPROFILE/HOMEPATH），保留 PATH/SystemRoot/WINDIR/TEMP/TMP、CREATE_NO_WINDOW、读输出 encoding=utf-8。
- 新测试隔离 os.environ（宿主设 ZCODE_ASAR 会真拉起宿主），也不依赖执行者身份（root 下误报）。
- 临时文件库的连接随 with TemporaryDirectory() 块关闭（contextlib.closing）：addCleanup(con.close) 晚于目录清理，在 Windows 删目录时报 WinError 32。
- 含中文/转义的脚本化修改：Write→单段 bytes 替换→write_bytes→语法对账。
- 等异步效果不许用固定 `sleep`（满载并跑是竞窗、偶发假红）：一律「条件成立即返回、至多数秒、小步轮询」的有界等待，helper 放文件头；存量固定 sleep 假红时按同款改造，不放宽断言。
- 满载下全量结论不作数；可跑的判据＝无失控/残留孤儿进程＋负载趋势下降＋代表性文件时长试点正常。等待/重试脚本每次采样要顺带记当前占用最高的几个进程（只记数字不定病因）；失控进程先取出生时刻对齐时间线再清。
- 无人值守批跑收尾清点现场：自起进程族与临时目录清零后在交付里注明。
- 主进程业务域的测试入口见 [main-process-domains.md](../../specs/main-process-domains.md) §6。整份加载内核的旧夹具必须接监督核（真实 `main-supervisor.cjs`、域源码读取、沙箱 `clearInterval`／`lstatSync`），否则域停用、依赖域启动副作用的断言会红；切片沙箱自带 `opTimeout` 会掩盖域绑定行漏解构，只有内核级集成能抓。

## 2. 隔离接缝与替身陷阱
- VM 切片测试：切片桩要捕获 sandbox；依赖源（stages 等）与预注入状态在切片前拼接好；切片区间不得引用区间外变量。
- harness 只注入真实作用域已有的名字；「点击没反应」先从 harness 删桩，再挂 CDP `window.error` 取证。
- 跨 realm：Node 域 `Map` 过不了 vm 域 `instanceof Map`、vm 域 `TypeError` 过不了 `assert.throws(…, TypeError)`——夹具在 vm 域内构造、改用消息正则断言、跨上下文比较先展开。
- **失败断言的差分炸弹**：`assert.equal`/`assert.deepStrictEqual` 失败时对两侧做全深度 inspect 差分（无视 `[util.inspect.custom]`，工作数组在原生堆），DOM 桩可枚举的 `parent`/`ownerDocument`/`children` 回链会把输出炸到指数膨胀——回链字段用 `Object.defineProperty` 定义成不可枚举；节点身份与元素存在性断言一律 `assert.ok`，绝不把 Element/桩当 assert 实际值（单侧引燃同样成立）。
- VM 沙箱必须暴露夹具的 Element 类（缺它 el instanceof Element 抛 ReferenceError 被 track 外层 catch 吞）；涉及 track 几何段的用例收尾断言 __zusageDiag.trackErr 为空（assertTrackClean）。
- 卡死活体取证：macOS `sample <pid> 2 -file`；线程被同步分配堵死时 `SIGUSR2` 诊断报告写不出。
- mock 断言：`execFile` 参数 join 后整串断言；`executeJavaScript` 返回的 JSON 先解析再断言。
- `tests/overlay-bridge.test.cjs` 的 `.zu-live` 替身是回放式（按 `innerHTML` 串回放）：重渲染后必须重新 querySelector 再断言。
- 测内嵌档位：改卡片/窗格宽度驱动 ResizeObserver 信号，不直接钳 `.zu-main` 内联宽。
- 真跑用例按真实规模输入（多 pid/多卷），单 pid 的绿不算；速率断言采集窗口拉开 ≥250ms（毫秒级偏差会超容差）。
- 基准数字只作同机多轮对比；依赖跨定时器合批/收窗/相位对齐的优化，收益必须真实定时器复核，mock 数字只当理论上界。
- 性能度量前先核对 `document.visibilityState`：窗口被遮挡时定时器被节流、rAF 停发，会把前台成本低估约一个数量级。
- 设置面板夹具经齿轮的公开打开路径拿面板引用；判已关闭先接住打开时的引用，再断言 `.open` 摘除加 `isConnected` 假。
- ctypes 结构体不追最新 flavor：用布局冻结的小版本逐字段声明（同 flavor 大小随版本增长）；核对看 SDK 头文件。
- 复现 CI 时序假红：`--require` 预载包住 `setTimeout`，排完短定时器后同步卡 15ms；`queueMicrotask` 收窗跨不过定时器回调之间的边界，用短的真实定时器。
- 主进程子进程 stderr 取不到：用 `_internals.rcSysCmd` 在 Electron 外复现。热换后跑哪版从系统侧 `ps` 连续快照取证；没抓到短命子进程不是证据。
- 时间边界断言先 fakeClock 再首帧，推进量留余量。自然日断言用可控时钟并覆盖午夜两侧；不放宽计数断言或等白天重跑。
- 根实现新测试走夹具替换数据库入口，默认不真查询；Python sqlite 替身须支持迭代与 fetchone（列表子类化游标）。
- 临时插件目录模拟 RUNTIME_FILES 时 .py 占位须是合法 Python；addCleanup 移除临时 sys.path 目录并恢复 sys.modules。真实 Node 验收同步测试优先复用 `cached_*` 字节缓存，只让核心冷热文件进验收队列。
- rmSync recursive 会顺 junction 删目标：先 unlinkSync 摘链接再递归。spawn 失败与死进程流写入是异步 error 事件，不走外层 try/catch。

## 3. 假绿灯反模式
- 源码正则匹配不算行为验证：关键链路用 VM 全链路 + fs 写入记录；跨行字符串拼接要断言拼接点之后的输出或真实 DOM（行末漏 `+` 时语法检查仍过、样式丢失）。
- 负向用例只改目标条件、其余前置全部成立；适用时变异验证「移除守卫会红」。
- 长期红的测试等于没有测试；断言按域拆分、分开报错。报 `skipped=N` 要说哪几个、为何跳过、让哪个平台/路径零覆盖。
- 本机依赖测试不算守卫：同一不变量必须有隔离等价测试，变异在真机不可用条件下复跑。
- 定责先 `--rerun-failed`，仍红再跑 HEAD 干净基线（`git worktree add --detach` 双树同跑，失败集合相同＝非本次引入），如实披露既有环境失败；外部 PR 看 fork/main 基线 + 模拟合并树两侧，PR 分支单跑的红不算。
- 实机前提测试单跑红、全量绿时复跑定责；`getComputedStyle` 序列化漂移先排除再定责。
- 同一契约串/argv 常被多个测试文件分别断言（先例 `.zu-git-sep`）：改共享串或 argv 前全仓 grep tests 找锁定点，漏一处即新红。
- 文本锁常见漏洞：「文档包含实现常量」的子串包含是单向锁、常量被改弱后仍是子串——独占一行的命令用整行相等。

## 4. 实机验证
- 验收前先核实实际监听端口与目标 renderer，再经 CDP 复现目标场景、核对结果与新增错误，按需截图；连上端口≠验收。内置浏览器视觉探针与 Electron 夹具只是独立网页或真机 CDP 无法覆盖时的补验手段。
- hover 卡行为只有真实指针能复现：合成事件驱不动 Electron hover 卡，伪 DOM 事件只在真浏览器可见，VM/stub 测不出。模拟「用户点击」必须真实鼠标驱动，接口路径替代不了（焦点副作用不同）；弹层是否收起以可见性为准，不看 DOM 是否存在。
- 活体验收以 DOM 实测为 ground truth：诊断对象≠FATAL 容器，diag `FATAL.*` 键缺席≠无帧，chip/状态条是否出数以 DOM 文本为准；运行中全 0 先查 diag 桥绑定再查库。
- diag 判读：`time` 自部署同一秒跳变才是重挂载实证；`version` 是浮层 VERSION 快照，忘升号会误判「未生效」，版本结论避开重注入后的首条落盘；遍历全部 `diag-*.json` 取 mtime 最新且 gen 递增者（固定盯 diag-0 会撞失活槽位；gen 计数跨重启重新起算，version 翻转才是重注入硬证据）。无 CDP 时：给 diag 加探针字段→部署热文件→等泵落盘→读实测，比逆向 bundle 快且准。
- 真实窗口禁发 Escape（宿主把会话生成中的 Escape 当「停止当前运行」）：关浮层走插件自己的 API 与外点，Escape 路径只在无头夹具验。真机几何套件禁派审查员，自己跑完并确认视口已复原。
- 活体用例红先查窗口可见性（锁屏/遮挡会超时或连累取消），可见后重跑，不当回归；不解锁、不抢用户前台，等「未锁+可见+键鼠空闲」再跑。用户在场时起跑看会不会真打到目标窗口，键鼠动且有焦点即中止。
- 隐藏或失焦窗口的 CDP 探针结果不可信，动作前先查可见性与焦点；隐藏窗口鼠标派发会被节流，动作前后比对触发器矩形与内宽判无效；失焦时 Chromium 不派发 blur/focus，焦点类缺陷要开焦点模拟复现；无头夹具页默认无焦点且 CDP 点击不移焦点，先开焦点模拟再排查。
- 几何量测等稳定判据，不等固定时长（短延时会读到过渡态）。连 CDP 前核实监听端口，截图用 captureScreenshot 免授权；拦截器只拦可信事件，收尾脚本可重入、探针输出先落盘。
- 第二实例的隔离 HOME 没有登录态、渲染端停引导页属预期：主桥请求队列可用，主进程白名单动作可直接验证，免 UI。第二实例先改 asar 再签、勿改 bundle 名与 BundleID，open 必须带 -n；隔离 env 开关名以当前宿主包 grep app.asar 为准（只覆盖 HOME 会静默 exit 0）；退出按 Helper PPID 找主进程 TERM，确认端口已关再删临时目录。
- `pkill -f` 的模式会匹配自身命令行：写成 `[r]c-abc` 这类不自匹配形式，或先 `ps` 取 PID 再 `kill`。勿用 `sandbox-exec` 整体套测试（无头 Chrome 在外层沙箱起不来）；屏蔽导致的跳过必须如实报告。
- 主进程行为可经页面直推请求按 requestId 截获回执，免 UI 验证；注入行号用 getScriptSource 对回，冷启动前先完全退出防单例吞参。
- 纯视觉/布局验证优先用内置浏览器（与宿主同 Chromium 管线）：起探针页→量化+截图→验完关标签停 server；像素观感按列聚簇量墨迹，不套字体度量公式。
- 截图：边距有底层文字残迹，入库前裁边补浮层边框色；backdrop blur 成色块的底字不用处理；含宿主账户头像交用户定；假输入锚点带可输入元素、浅色夹具自补语义变量、截图前鼠标归位。视觉回归（`scripts/ui_visual_accept.cjs`）N/A 的速度场景与「已知缺口」不算通过。
- bundle 全文 0 命中≠字段不存在：解析可能发生在别处；本机有宿主 monorepo 源码时先对照源码再回 bundle 定位。
- 用量库夹具照真实口径铺：请求完成才一次性 INSERT；`model_usage.started_at` 是毫秒；session_id 是 session_+长串（短前缀不能当等值条件）；compact 行带 query_source='compact'。

## 5. 大功能合并前的对抗式审核
- 修复后派新审核轮次（不复用同一代理）直到无 BLOCKER/MAJOR，多轮震荡即停下来报告；绿灯只证明「测过的东西对了」。
- 变异式审查：故意把实现改坏、看哪条测试红，红了才算真覆盖；全红≈变异体让浮层启动即崩，判变异体无效、不算击杀；红了不等于杀死，判定看失败用例名比基线多并逐条对照设计守卫。
- 审查员报的「存活」先复核其基线；结果分击杀/存活/未跑三类，未跑的自己补跑；判等价变异必须说得出理由（被外层门遮蔽、调用方已先判断等），说不出就补测试。
- 会改被测文件的审查任务须串行或各用独立副本，不能共享工作树；克隆只含已提交内容，变异前先提交新用例并跑绿未变异基线。
- 变异投在测试实际加载的那份文件，改 src 分片后先跑同步；产物与分片两遍变异跑完须逐字节还原并校验哈希。变异脚本显式指定并断言子进程 cwd 是克隆目录，不靠 shell 链；变异 old 不符判 SPEC_ERROR 须修正补跑，等价变异注明移除，不充数。
- 夹具里的换行、反斜杠、不可见空白用 `chr(10)`、`chr(92)`、`"\u00a0"` 显式拼，并打印实际插入内容的 `repr`，防多层转义假通过。

## 6. 交付前防返工门禁
- 宿主物理机制（更新链、后台调度、宽度测量）先证伪再上线，不凭假设。
- 运行期拉起子进程在 Windows 下必须带 CREATE_NO_WINDOW，防止每轮闪烁控制台黑框。
- 文件 mtime 比较测试与热重载用例不得假设亚毫秒时钟精度（Windows 文件系统时钟粒度约 15.6ms）：构造先后时间戳须显式偏移 >=0.05s 或直接 os.utime。
- 悬停卡/浮层内可点击控件必须在 pointerdown 响应（配合 mousedown stopPropagation+preventDefault），禁止仅绑 click 被宿主失焦或 100ms 流式重绘吞掉点击。
- 所有 Promise.race / AbortController 的超时兜底 setTimeout 必须在 .finally() 中 clearTimeout 并调用 timer.unref?.()。
## 7. 输出编码与只读连接
- `zusage.py`（CLI 与 `serve`）、`token_rate.py`、`patch_install.py`、`overlay_install.py`、`runtime_lock.py` 与两个 MCP 的 stdout 与 stderr 都钉成 UTF-8；只钉 stdout 时中文 Windows 的 stderr 诊断是 GBK 字节——主桥按 UTF-8 收只会落乱码，严格解码的测试直接 `UnicodeDecodeError`（契约锁 `tests/test_cli_stdio_utf8.py`）。
- SQLite 只读连接的 URI 一律经 `zusage._ro_db_uri(path)`（`token_rate.py` 内联同款），禁止手拼 `"file:" + as_posix()`——路径里的 `#` 会截断 URI 并丢掉只读模式（打开或新建另一个库并在父目录留下 0 字节文件）；静态守护与逐入口矩阵在 `tests/test_ro_db_uri.py`。

## 8. 会话资源中心契约索引
- extension-assets / assets_query 链路的契约测试面：渲染端 `tests/extension-assets.test.cjs`、`extension-assets-seam.test.cjs`、`extension-assets-hook.test.cjs`、`extension-view-assets.test.cjs`、`overlay-assets-menu.test.cjs`、`inject-assets-open.test.cjs`；数据层 `tests/test_assets_index.py`（归类/索引/列表/内容）、`test_assets_scope.py`（范围登记，合成库 `tests/helpers/session_assets_fixture.py`）、`test_assets_resolver.py`（解析与文件引用对抗矩阵）。改资源中心链路从这组进。
