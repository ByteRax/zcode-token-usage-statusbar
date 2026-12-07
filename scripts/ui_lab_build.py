#!/usr/bin/env python3
"""UI Lab 生成器（specs/ui-design-system.md §13；docs/ui/DESIGN.md）：产出 docs/ui/ui-lab.html。

同源原则：Lab 页面不手抄任何生产实现——Token / 图标 / 原语由 Lab 页面用 <script src> 直接加载生产分片，
状态条与各浮层是把仓库根的 overlay.js 注入 QA 宿主复刻页（tests/speed-tooltip-host/host.html）后真实渲染的。
本脚本只生成两类「会变、但不能手抄」的东西，并把它们的来源钉住：
  1. sources：被 Lab 加载的生产文件（overlay.js、三个 00-ui-* 分片、host.html）的 SHA-256——页面标签区展示，
     用来一眼看出预览对应哪一版产物；
  2. frames：五种界面状态的数据帧（normal / empty / long / error / 无帧的 loading 由页面自己处理），
     由真实的查询链路 zusage.main(['json', …]) 在**合成用量库**上产出（不是用户数据、不是手拼 JSON）；
  3. 外壳本身：docs/ui/src/ui-lab.src.html 的三个占位符换成上面两类内容、QA 复刻页的全部 <style>（画廊用）
     与画廊脚本 docs/ui/src/ui-lab.gallery.js。

确定性：时钟冻结在 fixed_now（TZ=UTC），合成库按 fixed_now 相对时间造数，同样的源码重复生成逐字节相同；
所以 `--check` 只是「重新生成一遍并与仓库里的文件逐字节比较」，不同步就红。

用法:
  python3 -B scripts/ui_lab_build.py            生成 docs/ui/ui-lab.html
  python3 -B scripts/ui_lab_build.py --check    只核对（check_all.py 一致性段调用）
零第三方依赖；不联网、不读用户数据库与运行目录。"""
import ast
import contextlib
import hashlib
import importlib.util
import io
import json
import os
import re
import sqlite3
import sys
import time
import types
from datetime import date as _date, datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_REL = "docs/ui/ui-lab.html"
SRC_HTML = "docs/ui/src/ui-lab.src.html"
SRC_GALLERY = "docs/ui/src/ui-lab.gallery.js"
SOURCES = ["overlay.js", "src/overlay/00-ui-a-tokens-and-icons.js", "src/overlay/00-ui-b-primitives.js",
           "src/overlay/00-ui-c-formatters.js", "tests/speed-tooltip-host/host.html"]
FIXED_NOW = datetime(2026, 12, 1, 9, 0, 0, tzinfo=timezone.utc)   # 周二上午：峰谷、今日窗口都有数据
MAIN_SID = "sess_main"


def _schema():
    """用量库表结构取自测试夹具（tests/test_statusbar_rate.py 的 SCHEMA），另补 part 表：
    子代理任务名从 part 读，缺表时整帧会话段会降级成空壳。"""
    with open(os.path.join(ROOT, "tests/test_statusbar_rate.py"), encoding="utf-8") as f:
        src = f.read()
    for n in ast.parse(src).body:
        if isinstance(n, ast.Assign) and getattr(n.targets[0], "id", "") == "SCHEMA":
            schema = ast.literal_eval(n.value)
            break
    else:
        raise SystemExit("SCHEMA not found in tests/test_statusbar_rate.py")
    return schema + "\ncreate table part (id text primary key, session_id text, data text, time_created integer, time_updated integer);\n"


def _seq(seed):
    """确定性伪随机（线性同余）；不用 random，保证逐字节可重现。"""
    state = [seed]

    def nxt(mod):
        state[0] = (state[0] * 1103515245 + 12345) % (1 << 31)
        return state[0] % mod
    return nxt


# 子会话 id 形态与真库一致：sess_subagent_ + 42 位十六进制 = 56 字符（子代理识别按前缀 + 长度）
SUB_A = "sess_subagent_" + "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678ab"
SUB_B = "sess_subagent_" + "0f9e8d7c6b5a4938271605243362415061728394cd"
assert len(SUB_A) == 56 and len(SUB_B) == 56


def make_db(path, variant):
    """合成用量库。variant: normal / empty / long。"""
    now = int(FIXED_NOW.timestamp() * 1000)
    hour, day = 3600 * 1000, 24 * 3600 * 1000
    nxt = _seq(20261201 if variant == "normal" else 20261202)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    con = sqlite3.connect(path)
    con.executescript(_schema())
    if variant == "empty":
        con.execute("insert into session(id,title,project_id,directory) values (?,?,?,?)",
                    (MAIN_SID, "", "proj_repo", "/repo"))
        con.commit()
        con.close()
        return {"sessions": 1, "requests": 0}
    # long：靠「七天里每天 130 次、每次十万级上下文」把会话累计推到亿级（不放大单次数值——
    # 单次输出放大会把生成耗时推到小时级，完成时间反而跑到别的会话后面），专测万/亿单位、超长标题与长模型名
    per_day_main = 130 if variant == "long" else 5
    long_title = ("很长的会话标题用来验证省略与悬浮完整名称的展示是否稳定不溢出 boundary-check-" + "ABCDEFGH" * 6
                  + "-" + "端到端一致性验收" * 4 + " 🧪🧪🧪")
    sessions = [
        (MAIN_SID, long_title if variant == "long" else "UI Lab 演示会话：Token 包装与规则锁", None, now - 6 * day, "proj_repo", "/repo"),
        ("sess_other", "另一个项目里的会话 B", None, now - 5 * day, "proj_other", "/other/project"),
        ("sess_old", "七天前的旧会话", None, now - 6 * day, "proj_old", "/old"),
        (SUB_A, "独立审查 UI Lab 的生成物与生产文件是否同源", MAIN_SID, now - 2 * hour, "proj_repo", "/repo"),
        (SUB_B, "跑视觉回归脚本并产出差异产物，不解释不建议", MAIN_SID, now - hour, "proj_repo", "/repo"),
    ]
    con.executemany("insert into session(id,title,parent_id,time_created,project_id,directory) values (?,?,?,?,?,?)", sessions)
    models = [("bigmodel", "glm-5.4", 120), ("bigmodel", "glm-5.3-flashx", 420), ("zai", "glm-5.4", 110),
              ("claude", "claude-sonnet-4-5-very-long-model-identifier-for-overflow-checks", 70)]
    rows, turns, tools, rid = [], [], [], 0

    def add(sid, t0, tps, ctx, src="main_turn", out=None):
        nonlocal rid
        out = out if out is not None else (400 + nxt(1800))
        ttft = 350 + nxt(900)
        gen_ms = int(out / tps * 1000)
        rid += 1
        turn_id = "msg_%049d" % rid
        rows.append(("r%05d" % rid, sid, turn_id, src, "zcode", *models[nxt(3)][:2], "completed", t0, t0 + ttft, t0 + ttft + gen_ms,
                     ttft + gen_ms, ttft, ctx, out, (200 + nxt(1500)), int(ctx * 0.7), int(ctx * 0.05), ctx + out, nxt(6), 0, 0))
        turns.append((sid, turn_id, "completed", 1 + nxt(3), 0, nxt(5), 0, ctx, out, 0, int(ctx * 0.7), int(ctx * 0.05), ctx + out, ttft + gen_ms, ttft))
        for _ in range(nxt(4)):
            tools.append((sid, ["Read", "Bash", "Edit", "Grep", "Write"][nxt(5)], "success", 20 + nxt(4000)))

    for sid, _t, _p, created, _pid, _d in sessions:
        if sid.startswith("sess_subagent"):
            continue
        for d in range(7):
            base = now - d * day
            if base < created:
                continue
            for i in range((per_day_main if d == 0 else max(3, per_day_main // 2)) if sid == MAIN_SID else 2):
                _prov, _model, tps = models[nxt(3 if variant != "long" else 4)]
                add(sid, base - (i + 1) * (25 + nxt(40)) * 60 * 1000, tps * (0.7 + nxt(60) / 100.0),
                    (100000 + nxt(27000)) if variant == "long" else (20000 + nxt(150000)))
    for i in range(4):
        add(MAIN_SID, now - (18 - i * 4) * 60 * 1000, 60 + nxt(120), 60000 + nxt(120000))
    for i in range(6):
        add(SUB_A if i % 2 else SUB_B, now - (50 - i * 6) * 60 * 1000, 300 + nxt(200), 5000 + nxt(20000), src="subagent", out=150 + nxt(600))
    con.executemany("insert into model_usage (id,session_id,turn_id,query_source,agent,provider_id,model_id,status,started_at,"
                    "first_token_at,completed_at,duration_ms,time_to_first_token_ms,input_tokens,output_tokens,reasoning_tokens,"
                    "cache_read_input_tokens,cache_creation_input_tokens,computed_total_tokens,tool_call_count,retry_count,"
                    "context_exceeded) values (%s)" % ",".join(["?"] * 22), rows)
    con.executemany("insert into turn_usage (session_id,turn_id,status,model_request_count,model_retry_count,tool_call_count,"
                    "tool_error_count,input_tokens,output_tokens,reasoning_tokens,cache_read_input_tokens,"
                    "cache_creation_input_tokens,computed_total_tokens,duration_ms,time_to_first_token_ms) values (%s)"
                    % ",".join(["?"] * 15), turns)
    con.executemany("insert into tool_usage(session_id,tool_name,status,duration_ms) values (?,?,?,?)", tools)
    parts = []
    for k, (sub, desc, prompt) in enumerate([
            (SUB_A, "独立审查 UI Lab", "独立审查 UI Lab：核对生成物与生产文件同源、夹具确定性"),
            (SUB_B, "跑视觉回归", "跑视觉回归：前后截图、计算样式、几何与行为断言")]):
        data = json.dumps({"type": "tool", "tool": "Agent", "callID": "call_%d" % k, "state": {"status": "completed",
                           "input": {"description": desc, "prompt": prompt}, "output": "agentId: %s\n子代理已完成。" % sub}},
                          ensure_ascii=False)
        parts.append(("part_%d" % k, MAIN_SID, data, now - (110 - k * 40) * 60 * 1000, now - (100 - k * 40) * 60 * 1000))
    con.executemany("insert into part(id,session_id,data,time_created,time_updated) values (?,?,?,?,?)", parts)
    con.commit()
    con.close()
    return {"sessions": len(sessions), "requests": len(rows)}


def _frame(home, gate=True):
    """在冻结时钟（TZ=UTC）下走真实查询链路取一帧。

    必须在**环境被清空的子进程**里做：查询库的默认库路径是模块导入时按当时的 HOME 固定下来的模块量，
    在当前进程里先导入再改 HOME 不会生效（第一版就这样读到了真实库）。子进程只拿到 HOME（指向合成库所在的
    临时目录）、TZ 与最小 PATH，不继承任何 ZCODE_* / ZUSAGE_* 变量，所以发现不了插件配置与真实库。
    Windows 另带同一目录的 USERPROFILE（那里的 Path.home() 不读 HOME：先 USERPROFILE，再 HOMEDRIVE+HOMEPATH，
    只给 HOME 会在导入查询库时就抛 Could not determine home directory），并透传 SystemRoot、把 TEMP / TMP 钉到
    合成目录：加密与套接字 provider、临时文件都离不开这三个底座变量。"""
    import subprocess
    env = {"HOME": home, "TZ": "UTC", "PATH": os.defpath, "PYTHONDONTWRITEBYTECODE": "1"}
    if os.name == "nt":
        env["USERPROFILE"] = home
        if os.environ.get("SystemRoot"):
            env["SystemRoot"] = os.environ["SystemRoot"]
        env["TEMP"] = env["TMP"] = os.path.dirname(home)
    r = subprocess.run([sys.executable, "-B", os.path.abspath(__file__), "--frame-worker", home],
                       capture_output=True, env=env, cwd=ROOT, timeout=120)
    if r.returncode != 0:
        raise SystemExit("frame worker failed: " + r.stderr.decode("utf-8", "replace")[-400:])
    frame = json.loads(r.stdout.decode("utf-8"))
    if gate:                                   # 变异验证用接缝：M01 把它关掉，测试必须红
        _assert_synthetic(frame)
    return frame


def _assert_synthetic(frame):
    """写出前的硬闸：这一帧只能包含合成库里的会话。任何一处对不上就终止，不把别处的数据写进文件。"""
    synthetic = {MAIN_SID, "sess_other", "sess_old", SUB_A, SUB_B}
    sid = (frame.get("session") or {}).get("sid")
    # 顶层 session 是「最新会话」：空库里它是一张空壳（sid 为空串），其余状态必须是合成主会话
    # 拒绝消息一律带稳定前缀：测试按前缀区分「硬闸拒绝」与「取帧子进程自己没走完」，不耦合措辞
    if sid != MAIN_SID and not (sid == "" and all((r.get("turns") or 0) == 0 for r in frame.get("recent") or [])):
        raise SystemExit("synthetic gate: frame session is not the synthetic main session: %r" % (sid,))
    known = set(frame.get("known_sids") or [])
    if not known <= synthetic:
        raise SystemExit("synthetic gate: frame knows non-synthetic sessions: %r" % sorted(known - synthetic)[:4])
    sh = frame.get("speed_history") or {}
    if not set(sh.get("sids") or []) <= synthetic:
        raise SystemExit("synthetic gate: speed_history has non-synthetic sessions")
    for row in frame.get("recent") or []:
        if row.get("sid") not in synthetic:
            raise SystemExit("synthetic gate: recent has non-synthetic session: %r" % (row.get("sid"),))


def _frame_worker(home):
    """子进程入口：此时 HOME 已是合成库所在的临时目录，再导入查询库。"""
    os.environ["TZ"] = "UTC"
    if hasattr(time, "tzset"):
        time.tzset()
    spec = importlib.util.spec_from_file_location("zu_lab", os.path.join(ROOT, "zusage.py"))
    Z = importlib.util.module_from_spec(spec)
    sys.argv = ["zusage.py"]
    spec.loader.exec_module(Z)
    db = Z.zcode_db_path()
    expected = os.path.join(home, ".zcode", "cli", "db", "db.sqlite")
    if os.path.abspath(str(db)) != os.path.abspath(expected):
        raise SystemExit("refusing: query library resolved a database outside the synthetic HOME")
    fixed_naive = FIXED_NOW.replace(tzinfo=None)

    class _DT(datetime):
        @classmethod
        def now(cls, tz=None):
            return FIXED_NOW if tz is not None else fixed_naive

    class _D(_date):
        @classmethod
        def today(cls):
            return fixed_naive.date()

    class _Time:
        def __getattr__(self, name):
            return getattr(time, name)

        @staticmethod
        def time():
            return FIXED_NOW.timestamp()

    Z.datetime, Z.time = _DT, _Time()
    if hasattr(Z, "date"):
        Z.date = _D
    req = json.dumps({"sids": [MAIN_SID], "scopes": [{"sid": MAIN_SID, "workspaceIdentity": ""}]})
    code = Z.main(["json", req])
    if code not in (0, None):
        raise SystemExit("zusage json exited %s" % code)


def _js_literal(text):
    """放进 <script> 里的字符串字面量：JSON 转义，再把 < 换成 \u003c，杜绝内容里出现 </script> 提前闭合。"""
    return json.dumps(text, ensure_ascii=False).replace("<", "\\u003c")


def generate():
    import tempfile
    frames = {}
    with tempfile.TemporaryDirectory(prefix="zu-ui-lab-") as tmp:
        for variant in ("normal", "empty", "long"):
            home = os.path.join(tmp, variant, "home")
            make_db(os.path.join(home, ".zcode", "cli", "db", "db.sqlite"), variant)
            frame = _frame(home)
            for key in ("all_projects_rev", "speed_days_rev", "speed_history_rev"):
                if key in frame:
                    frame[key] = "ui-lab." + key        # 查询库给每个进程发不同的修订号；Lab 的帧是静态的，钉成定值才可逐字节重现
            frames[variant] = frame
    frames["error"] = dict(frames["normal"], stats_error={
        "message": "query failed: no response from resident process (UI Lab fixture)", "at": int(FIXED_NOW.timestamp() * 1000)})
    sources = {}
    for rel in SOURCES:
        with open(os.path.join(ROOT, rel), "rb") as f:
            sources[rel] = hashlib.sha256(f.read()).hexdigest()
    payload = {"generator": "scripts/ui_lab_build.py", "fixed_now_ms": int(FIXED_NOW.timestamp() * 1000), "sources": sources,
               "frames": frames}
    with open(os.path.join(ROOT, SRC_HTML), encoding="utf-8") as f:
        shell = f.read()
    with open(os.path.join(ROOT, SRC_GALLERY), encoding="utf-8") as f:
        gallery = f.read()
    with open(os.path.join(ROOT, "tests/speed-tooltip-host/host.html"), encoding="utf-8") as f:
        host = f.read()
    host_styles = "\n".join(re.findall(r"<style[^>]*>([\s\S]*?)</style>", host))
    if not host_styles or "</script" in host_styles.lower():
        raise SystemExit("host.html styles missing or unsafe")
    out = shell
    lab_js = "window.ZU_LAB = " + json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":")).replace("<", "\\u003c") + ";"
    for marker, value in (("<!--@HOST_STYLES-->", host_styles), ("/*@ZU_LAB*/", lab_js), ("/*@GALLERY_JS*/", _js_literal(gallery))):
        if out.count(marker) != 1:
            raise SystemExit("placeholder %s must appear exactly once in %s" % (marker, SRC_HTML))
        out = out.replace(marker, value)
    header = ("<!-- 自动生成（python3 -B scripts/ui_lab_build.py），勿手改；手写源在 docs/ui/src/。 -->\n")
    return header + out


def main(argv):
    if len(argv) == 2 and argv[0] == "--frame-worker":
        return _frame_worker(argv[1]) or 0
    check = "--check" in argv
    out = os.path.join(ROOT, OUT_REL)
    text = generate()
    if check:
        current = ""
        if os.path.exists(out):
            with open(out, encoding="utf-8") as f:
                current = f.read()
        if current != text:
            print("[失败] ui_lab_build: %s 与当前源码不同步，运行 python3 -B scripts/ui_lab_build.py 重新生成" % OUT_REL)
            return 1
        print("[通过] ui_lab_build: 生成文件与源码同步")
        return 0
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8", newline="") as f:
        f.write(text)
    print("written %s (%d bytes)" % (OUT_REL, len(text.encode("utf-8"))))
    return 0


if __name__ == "__main__":
    # 命令行输出钉 UTF-8（hooks/usage_mcp/token_rate 同款）：默认代码页下中文输出是 GBK 字节，
    # 按 UTF-8 解码管道输出的调用方（check_all、测试）读线程直接 UnicodeDecodeError，
    # subprocess 的 stdout/stderr 整个变 None。
    for _stream in (sys.stdout, sys.stderr):
        if hasattr(_stream, "reconfigure"):
            _stream.reconfigure(encoding="utf-8", errors="replace")
    sys.exit(main(sys.argv[1:]))
