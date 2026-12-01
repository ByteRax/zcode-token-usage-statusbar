# -*- coding: utf-8 -*-
"""tests/*.test.cjs 夹具的跨平台可移植性静态棘轮：Windows 上恒红、macOS 上恒绿的夹具写法不许再新增。

这些写法在 macOS 上都是绿的，只有 Windows 上跑才红（rules/tests.md §1 的陷阱 ② 与「整文件 vm 加载
inject-main.cjs 的夹具」，以及 vm 沙箱写死平台的权限位陷阱）。本棘轮按文本特征拦，各有自测用例锁住识别器的
形状；窗口 URL 两条只认「窗口 URL 位置」的写法，渲染端夹具的 location.href、URL 编码样本与注释行不受限。
第五条规则与平台无关、管的是确定性：全 IIFE 渲染端夹具的沙箱必须冻结 performance.now（heavy() 的跳拍门
以墙钟计单拍成本，否则用例按机器负载偶发红）。

已知盲区（有意不做，避免启发式越拦越宽）：模板字符串里的 URL、名字不含 url 的变量承接的 URL 字面量、
经变量转递后的路径比较、switch-case / assert.equal 形式的路径比较、跨行的按平台三元表达式；沙箱平台经参数
或变量转递（`platform: p || 'darwin'`）、真实 `fs` 写在 `platform` 行之前或隔了两行以上、真实 `fs` 以别名注入的写法。
第五条的盲区：rAF / interval 桩经变量或参数转递进沙箱、写成方法简写（`requestAnimationFrame(fn) {…}`）或在沙箱建好后
经赋值补桩的全 IIFE 夹具认不出；豁免按文件计——同文件别处的 `performance: {`（如 perf-observe 的数据夹具）也会让未冻结
的沙箱免检。
"""
import re
import unittest
from pathlib import Path

TESTS = Path(__file__).resolve().parent

# 装载 inject-main.cjs 的夹具：正文出现文件名，或经 overlay-extract 助手切片装载
LOADS_INJECT_MAIN = re.compile(r"inject-main\.cjs|\bsliceInject\b|\bgetInjectSlice\b")
# 无盘符的 file:/// 字面量（file:///C:/… 带盘符的不算）
DRIVE_LESS_URL = re.compile(r"""["']file:///((?![A-Za-z]:/)[^"'\s]*)["']""")
HARDCODED_DRIVE_URL = re.compile(r"""["']file:///[A-Za-z]:/[^"'\s]*["']""")
# 夹具根跟着当前盘走：仓库在哪个盘，它就在哪个盘（按盘符根解析，或从 cwd 解析出盘符根）
CURRENT_DRIVE_ROOT = re.compile(r"path\.(?:resolve|join|win32\.resolve|win32\.join)\(\s*path\.sep\b|path\.(?:parse|win32\.parse)\(.+?\)\.root")
PLATFORM_BRANCH = re.compile(r"platform|posix|darwin", re.I)
# 字面量落在窗口 URL 上：webContents 替身的 getURL，或赋给名字带 URL 的变量 / 键
WINDOW_URL_LINE = re.compile(r"getURL|\b\w*(?:URL|Url|url)\w*\s*[:=]")
# 用例表里的「应判外部页」反例（数组元素形态 / 标了 skipped），不是夹具自己的窗口 URL
NEGATIVE_CASE = re.compile(r"""\[\s*["']file:///|\["']skipped["']|越出""")
COMMENT_LINE = re.compile(r"^(//|\*|/\*)")
# resolveQuotaPaths 会过 path.resolve 的三个路径键；settingPath / secretsPath 原样透传，不在其内
RESOLVED_PATH_ARG = re.compile(r"""(credsPath|customCfgPath|builtinCfgPath):\s*["'](/[^"'\s]+)["']""")
POSIX_PATH_IMPL = re.compile(r"pathImpl:\s*[\w$.]*posix\b")
# vm 沙箱：process 对象里写死平台字符串（process: { platform: 'darwin' }），且同一对象字面量里挂了真实 fs
VM_SANDBOX = re.compile(r"\bvm\.(?:createContext|runInNewContext|runInContext|Script)\b")
REAL_FS = re.compile(r"\b(?:const|let|var)\s+fs\s*=\s*require\(\s*['\"](?:node:)?fs['\"]\s*\)")
LITERAL_SANDBOX_PLATFORM = re.compile(r"""\bprocess\s*:\s*\{[^}\n]*?\bplatform\s*:\s*['"]\w+['"]\s*[,}]""")
FS_SHORTHAND = re.compile(r"[\s,{[]fs[\s,}\]]")
TRAILING_COMMENT = re.compile(r"""\s//.*$""")
# 全 IIFE 渲染端夹具：沙箱里同时有 rAF 桩与 interval 桩（会驱动 heavy() 对账拍）
RAF_STUB = re.compile(r"requestAnimationFrame\s*:")
INTERVAL_STUB = re.compile(r"\bsetInterval\s*:")
# 沙箱里冻结的 perf 时钟（overlay-lifecycle 夹具的约定：performance: { now: () => 0 }）
PERF_CLOCK_PIN = re.compile(r"performance\s*:\s*\{")


def _lines(text):
    """非注释行 → [(行号, 行文本)]。"""
    return [(no, line.strip()) for no, line in enumerate(text.splitlines(), 1) if not COMMENT_LINE.match(line.strip())]


def hand_written_window_urls(text):
    """装载 inject-main.cjs 的夹具里，不在平台分支行上、写在窗口 URL 位置的无盘符 file:/// 字面量 → [(行号, 行文本)]。"""
    if not LOADS_INJECT_MAIN.search(text):
        return []
    return [(no, line) for no, line in _lines(text)
            if DRIVE_LESS_URL.search(line) and WINDOW_URL_LINE.search(line) and not PLATFORM_BRANCH.search(line)]


def mixed_drive_lines(text):
    """夹具根跟着当前盘走的文件里，写在窗口 URL 位置、写死盘符的 file:///X:/ 字面量 → [(行号, 行文本)]（同盘才判得出内外页）。"""
    if not CURRENT_DRIVE_ROOT.search(text):
        return []
    return [(no, line) for no, line in _lines(text)
            if HARDCODED_DRIVE_URL.search(line) and WINDOW_URL_LINE.search(line) and not NEGATIVE_CASE.search(line)]


def creds_literal_compares(text):
    """既作 credsPath / customCfgPath / builtinCfgPath 传入、又被 == / != 按字面量比较的路径字面量 → [(行号, 字面量)]（按行去重）。
    注入 pathImpl: <任意别名>.posix 的文件按 POSIX 形状写期望值（rules/tests.md §1 ② 的既定做法），不拦。"""
    if POSIX_PATH_IMPL.search(text):
        return []
    hits = []
    for arg in RESOLVED_PATH_ARG.finditer(text):
        lit = re.escape(arg.group(2))
        cmp = re.compile(r"""[!=]==?\s*["']""" + lit + r"""["']|["']""" + lit + r"""["']\s*[!=]==?""")
        for no, line in _lines(text):
            if cmp.search(line) and (no, arg.group(2)) not in hits:
                hits.append((no, arg.group(2)))
    return hits


def literal_platform_with_real_fs(text):
    """vm 沙箱里把 process.platform 写死成字符串、同一对象字面量（本行与后两行）又挂了真实 fs 的位置 → [(行号, 行文本)]。
    Windows 的 fs 对文件恒报 0o666：被测代码里「非 win32 才查权限位」的分支于是把 0600 写出的夹具文件判成
    权限过宽（issue #553 的安全集成用例 13 例里 9 例因此在 Windows 恒红）。沙箱平台取真实 process.platform，
    或同时注入目标平台的 fs 替身。"""
    if not (VM_SANDBOX.search(text) and REAL_FS.search(text)):
        return []
    lines = text.splitlines()
    hits = []
    for no, line in enumerate(lines, 1):
        if COMMENT_LINE.match(line.strip()):
            continue
        # 同一对象字面量（本行与后两行）里挂了真实 fs：注释行与行尾注释不算代码
        window = " ".join(TRAILING_COMMENT.sub("", ln) for ln in lines[no - 1:no + 2] if not COMMENT_LINE.match(ln.strip()))
        if LITERAL_SANDBOX_PLATFORM.search(TRAILING_COMMENT.sub("", line)) and FS_SHORTHAND.search(window):
            hits.append((no, line.strip()))
    return hits


def unpinned_perf_clock(text):
    """全 IIFE 渲染端夹具（沙箱同时有 requestAnimationFrame 与 setInterval 桩，会驱动 heavy() 对账拍）里没有冻结
    performance.now 的位置 → [(行号, rAF 桩所在行)]。
    沙箱没有 performance 时 perfMs() 回落 Date.now()，heavy() 的 v349 跳拍降频（单拍 ≥16ms 就跳过之后 600ms 内
    的对账拍）成了墙钟随机数：冷进程启动阶段那一拍偶发超 16ms，api.attach 的立即对账（instSid 只在这里赋值）与
    tick 对账全部早退，用例按「身份未知」渲染而偶发红（机器满载时 6.5%）。约定同 overlay-lifecycle 夹具：沙箱注入
    `performance: { now: () => 0 }`；需要注入耗时的用例在 inject 后经沙箱重写。"""
    lines = _lines(text)
    if not (any(RAF_STUB.search(line) for _, line in lines) and any(INTERVAL_STUB.search(line) for _, line in lines)):
        return []
    if any(PERF_CLOCK_PIN.search(line) for _, line in lines):
        return []
    return [(no, line) for no, line in lines if RAF_STUB.search(line)][:1]


def read_test(path):
    """逐文件读；解不出的文件带着文件名报出来，不让三个用例一起因 UnicodeDecodeError 失败。"""
    try:
        return path.read_text(encoding="utf-8")
    except UnicodeDecodeError as exc:
        raise AssertionError("%s 不是 UTF-8（%s）" % (path.relative_to(TESTS).as_posix(), exc)) from None


def cjs_files():
    """tests/*.test.cjs 与 tests/helpers/*.cjs（夹具助手同样会被整份装载）。"""
    return sorted(TESTS.glob("*.test.cjs")) + sorted((TESTS / "helpers").glob("*.cjs"))


def offenders(detect):
    """全目录扫描 → {相对路径: 命中}。"""
    found = {}
    for path in cjs_files():
        lines = detect(read_test(path))
        if lines:
            found[path.relative_to(TESTS).as_posix()] = lines
    return found


class DetectorShapeTests(unittest.TestCase):
    """识别器自身的行为锁：三条规则各给命中与不命中的样本。"""

    def test_hand_written_window_url(self):
        head = "const S = fs.readFileSync('inject-main.cjs');\n"
        sliced = "const { sliceInject } = require('./helpers/overlay-extract.cjs');\n"
        self.assertEqual([no for no, _ in hand_written_window_urls(head + 'getURL: () => "file:///client/resources/app/out/renderer/index.html"\n')], [2])
        self.assertEqual([no for no, _ in hand_written_window_urls(head + "const PAGE_URL = 'file:///fixture/index.html';\n")], [2])
        # 经助手切片装载 inject-main 的夹具同样受管
        self.assertEqual([no for no, _ in hand_written_window_urls(sliced + 'const wc = { getURL: () => "file:///x/index.html" };\n')], [2])
        # 不装载 inject-main.cjs 的渲染端夹具：location.href 是浏览器地址，不过主进程页门
        self.assertEqual(hand_written_window_urls("const sandbox = { location: { href: 'file:///fixture' } };\n"), [])
        # 装载了 inject-main.cjs 的文件里，location.href、URL 编码样本与注释行同样不是窗口 URL
        self.assertEqual(hand_written_window_urls(head + "location: { href: 'file:///fixture' },\n"), [])
        self.assertEqual(hand_written_window_urls(head + "assert.deepEqual(calls.got, ['ext', 'file:///a%20b/c']);\n"), [])
        self.assertEqual(hand_written_window_urls(head + "// PAGE_URL = 'file:///fixture/index.html' 已废弃\n"), [], "注释行不当代码")
        # 按平台分支写全两形态的行由 mixed_drive_lines 另行核对
        branch = head + "getURL: () => (process.platform === 'win32' ? 'file:///C:/fixture/index.html' : 'file:///fixture/index.html')\n"
        self.assertEqual(hand_written_window_urls(branch), [])
        self.assertEqual(DRIVE_LESS_URL.search('"https://evil.example/"'), None)
        self.assertEqual(DRIVE_LESS_URL.search('"file:///C:/fixture/index.html"'), None, "带盘符的不算无盘符")

    def test_mixed_drive(self):
        bad = ("const FX = process.platform === 'win32' ? path.resolve(path.sep, 'fixture') : '/fixture';\n"
               "const PAGE_URL = (process.platform === 'win32' ? 'file:///C:/fixture/index.html' : 'file:///fixture/index.html');\n")
        self.assertEqual([no for no, _ in mixed_drive_lines(bad)], [2])
        consistent = ("const FX = process.platform === 'win32' ? 'C:\\\\fixture' : '/fixture';\n"
                      "const PAGE_URL = (process.platform === 'win32' ? 'file:///C:/fixture/index.html' : 'file:///fixture/index.html');\n")
        self.assertEqual(mixed_drive_lines(consistent), [], "根与 URL 都写死 C: 时同盘，不算")
        derived = ("const FX = process.platform === 'win32' ? path.resolve(path.sep, 'fixture') : '/fixture';\n"
                   "const PAGE_URL = require('node:url').pathToFileURL(path.join(FX, 'index.html')).href;\n")
        self.assertEqual(mixed_drive_lines(derived), [], "URL 由夹具根推导")
        other_root = ("const FX = process.platform === 'win32' ? path.win32.resolve(path.sep, 'fixture') : '/fixture';\n"
                      "const URL0 = process.platform === 'win32' ? 'file:///C:/fixture/index.html' : 'file:///fixture/index.html';\n")
        self.assertEqual([no for no, _ in mixed_drive_lines(other_root)], [2], "win32.resolve(path.sep, …) 同样跟着当前盘走")
        cwd_root = ("const FX = process.platform === 'win32' ? path.parse(process.cwd()).root + 'fixture' : '/fixture';\n"
                    "const HOST_URL = process.platform === 'win32' ? 'file:///C:/fixture/index.html' : 'file:///fixture/index.html';\n")
        self.assertEqual([no for no, _ in mixed_drive_lines(cwd_root)], [2], "path.parse(cwd).root 同样跟着当前盘走")
        negative = ("const FX = process.platform === 'win32' ? path.resolve(path.sep, 'fixture') : '/fixture';\n"
                    "  [{ action: 'x' }, 'file:///D:/elsewhere/index.html', 'skipped'],   // 越出 resourcesPath 的反例\n")
        self.assertEqual(mixed_drive_lines(negative), [], "用例表里标了 skipped 的外部页反例不算")
        comment_only = ("const FX = process.platform === 'win32' ? path.parse(process.cwd()).root + 'fixture' : '/fixture';\n"
                        "// 旧写法 'file:///C:/fixture/index.html' 已废弃\n")
        self.assertEqual(mixed_drive_lines(comment_only), [], "注释里的带盘符 URL 不算")

    def test_creds_literal_compare(self):
        bad = ('Q.createQuotaClient({ credsPath: "/virtual/credentials.json", customCfgPath: "/virtual/provider_config.json",\n'
               '  readFile: (p) => { if (p === "/virtual/credentials.json") return CREDS; } })\n'
               'if (p === "/virtual/quota-secrets.json") return {};\n')
        self.assertEqual(creds_literal_compares(bad), [(2, "/virtual/credentials.json")])
        self.assertEqual(creds_literal_compares('credsPath: "/a/credentials.json", readFile: (p) => p !== "/a/credentials.json"'),
                         [(1, "/a/credentials.json")], "!== 同样按字面量比较")
        self.assertEqual(creds_literal_compares('customCfgPath: "/virtual/provider_config.json", readFile: (p) => p === "/virtual/provider_config.json"'),
                         [(1, "/virtual/provider_config.json")], "customCfgPath 同样过 path.resolve")
        good = ('credsPath: "/virtual/credentials.json",\n'
                '  readFile: (p) => p.endsWith("credentials.json") ? CREDS : null,\n'
                '  readFile2: (p) => { if (p === CREDS_PATH) return CREDS; }\n')
        self.assertEqual(creds_literal_compares(good), [], "归一化后比较 / endsWith 不算")
        posix_shape = ('Q.createQuotaClient({ pathImpl: P.posix, credsPath: "/virtual/credentials.json",\n'
                       '  readFile: (p) => { if (p === "/virtual/credentials.json") return CREDS; } })\n')
        self.assertEqual(creds_literal_compares(posix_shape), [], "注入 path.posix（任意别名）的用例按 POSIX 形状写期望值")

    def test_literal_platform_with_real_fs(self):
        head = "const fs = require('node:fs');\nconst sandbox = vm.createContext({\n"
        bad = head + "  process: { platform: 'darwin' }, path, fs, HERE: here,\n"
        self.assertEqual([no for no, _ in literal_platform_with_real_fs(bad)], [3])
        # fs 写在下一行同样算：对象字面量还没结束
        self.assertEqual([no for no, _ in literal_platform_with_real_fs(head + "  process: { platform: 'darwin' },\n  path, fs, URL,\n")], [3])
        # 取真实平台是正确写法
        self.assertEqual(literal_platform_with_real_fs(head + "  process: { platform: process.platform }, path, fs,\n"), [])
        # 只写死平台、沙箱里没有 fs（平台分支用替身测）：不受管
        self.assertEqual(literal_platform_with_real_fs(head + "  process: { platform: 'win32' }, execFile: fakeExec,\n"), [])
        # 不是 process 对象上的 platform（navigator.platform 是渲染端夹具）
        self.assertEqual(literal_platform_with_real_fs(head + "  navigator: { platform: 'MacIntel' }, fs,\n"), [])
        # fs 不是从 node:fs 来的（同名替身）
        self.assertEqual(literal_platform_with_real_fs("const fs = { readFileSync: () => '{}' };\nconst sb = vm.createContext({ process: { platform: 'darwin' }, fs });\n"), [])
        # 经参数 / 变量转递的平台与注释行是已知盲区
        self.assertEqual(literal_platform_with_real_fs(head + "  process: { platform: p || 'darwin' }, fs,\n"), [])
        self.assertEqual(literal_platform_with_real_fs(head + "  // process: { platform: 'darwin' }, path, fs,\n"), [])
        # platform 不是 process 对象的第一个键同样算；行尾注释与窗口里注释行中的 fs 不是代码
        self.assertEqual([no for no, _ in literal_platform_with_real_fs(head + "  process: { resourcesPath: R, platform: 'darwin' }, fs,\n")], [3])
        self.assertEqual(literal_platform_with_real_fs(head + "  process: { platform: 'darwin' }, execFile: fake, // path, fs,\n"), [])
        self.assertEqual(literal_platform_with_real_fs(head + "  process: { platform: 'darwin' },\n  // path, fs,\n  execFile: fake,\n"), [])

    def test_unpinned_perf_clock(self):
        head = "  const sandbox = vm.createContext({ window, document, console,\n"
        timers = "    setInterval: (fn, ms) => { timers.set(++id, { fn, ms, interval: true }); return id; },\n"
        raf = "    requestAnimationFrame: fn => { frames.set(++id, fn); return id; }, cancelAnimationFrame: n => frames.delete(n),\n"
        self.assertEqual([no for no, _ in unpinned_perf_clock(head + timers + raf)], [3], "rAF 桩所在行就是缺冻结的位置")
        self.assertEqual(unpinned_perf_clock(head + "    performance: { now: () => 0 },\n" + timers + raf), [], "冻结为 0 的夹具不受管")
        self.assertEqual(unpinned_perf_clock(head + timers + "    performance: { now: () => 0 }, requestAnimationFrame: fn => {},\n"), [],
                         "冻结与 rAF 桩写在同一行同样算冻结")
        # 只有 rAF 桩、没有 interval 桩（不驱动对账拍）的沙箱不受管；只有定时器桩、没有 rAF 的同样不受管
        self.assertEqual(unpinned_perf_clock(head + raf), [])
        self.assertEqual(unpinned_perf_clock(head + timers), [])
        # 注释里写冻结不算；rAF 桩只出现在注释里也不是夹具
        self.assertEqual([no for no, _ in unpinned_perf_clock(head + "    // performance: { now: () => 0 }, 已有\n" + timers + raf)], [4])
        self.assertEqual(unpinned_perf_clock(head + timers + "    // requestAnimationFrame: fn => {}\n"), [])


class FixturePortabilityTests(unittest.TestCase):
    maxDiff = None

    def test_inject_main_fixtures_do_not_hand_write_window_urls(self):
        self.assertIn(TESTS / "inject-git-status.test.cjs", cjs_files(), "测试目录没找到用例文件")
        self.assertEqual(offenders(hand_written_window_urls), {},
                         "窗口 URL 由带盘符的夹具根推导（pathToFileURL(path.join(FX, …))），不手写无盘符的 file:///…；"
                         "应判外部页的反例用 https:// 地址")

    def test_current_drive_fixture_root_is_not_paired_with_a_hardcoded_drive_url(self):
        self.assertEqual(offenders(mixed_drive_lines), {},
                         "夹具根跟着当前盘走时，窗口 URL 也必须由它推导：写死 C: 在仓库不在 C: 盘的机器上整窗被判外部页")

    def test_resolved_quota_paths_are_never_compared_as_a_literal(self):
        self.assertEqual(offenders(creds_literal_compares), {},
                         "readFile 替身按字面量比较 credsPath / customCfgPath / builtinCfgPath 在 win32 恒不等：先 path.resolve 再比，或 endsWith 文件名")

    def test_vm_sandbox_platform_is_never_a_literal_next_to_the_real_fs(self):
        self.assertEqual(offenders(literal_platform_with_real_fs), {},
                         "vm 沙箱的 process.platform 写死字符串再挂真实 fs：Windows 的 fs 恒报 0o666，0600 夹具被判成权限过宽；"
                         "取真实 process.platform，或同时注入目标平台的 fs 替身")

    def test_full_overlay_harnesses_freeze_the_perf_clock(self):
        self.assertEqual(offenders(unpinned_perf_clock), {},
                         "全 IIFE 渲染端夹具的沙箱必须冻结 performance.now：heavy() 的 v349 跳拍门以墙钟计单拍成本，"
                         "冷进程首拍偶发 ≥16ms 就吞掉 api.attach / tick 的对账，用例按身份未知渲染而偶发红")


if __name__ == "__main__":
    unittest.main()
