# -*- coding: utf-8 -*-
"""zusage.py serve 的入站编码契约：真子进程读一行非 ASCII 的请求。

serve 是主桥拉起的常驻查询进程，请求行由主进程按 JSON.stringify 写入（非 ASCII 原样
上线）。它原本只给 stdout 做了 reconfigure，stdin 按进程默认编码解码；主桥与
mobile-relay.cjs spawn 它时不注入 PYTHONIOENCODING / PYTHONUTF8（WorkBuddy 的
wb-overlay.cjs 注入了），中文 Windows 的管道 stdin 默认是区域代码页（GBK）——远端分栏的
workspaceIdentity 含非 ASCII 时被解成乱码，_remote_fetch 查不到已配置的目标，分栏恒
remote_missing。

进程内的 serve 用例用 StringIO 顶替 stdin，咬不到这一层。这里起真子进程，并用
LEGACY_STDIN 把管道钉成 GBK：UTF-8 环境的机器同样只靠真跑咬不到。默认的区域代码页
解码带 surrogateescape（畸形字节不抛错），`:strict` 是额外钉上的，让畸形请求在未修代码上
必崩、咬合不依赖机器。

脚本拷到临时目录跑：serve 启动即按 TTL 拉新价表，临时目录里的 config.json 关掉
联网，回归不出网；HOME 也指向临时目录，读不到真实配置与用量库。
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
# zusage 的同目录依赖（缺 usage_stats 走降级分支，缺 token_pricing 整特性降级）
RUNTIME = ("zusage.py", "usage_stats.py", "token_pricing.py")
NO_WINDOW = 0x08000000 if os.name == "nt" else 0
LEGACY_STDIN = {"PYTHONIOENCODING": "gbk:strict"}
IDENTITY = "remote:ssh:u@h:/home/用户/项目"


def isolated_env(home):
    """剥掉宿主、插件与 Python 自己的环境变量，HOME 指向临时目录，禁写字节码。"""
    env = {name: value for name, value in os.environ.items()
           if not name.startswith(("ZCODE_", "ZUSAGE_", "PYTHON"))
           and name.upper() not in ("HOME", "USERPROFILE")}
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env["HOME"] = env["USERPROFILE"] = str(home)
    return env


def request_bytes(identity):
    return (json.dumps({"sids": ["session_serve_1"],
                        "scopes": [{"sid": "session_serve_1", "workspaceIdentity": identity}]},
                       ensure_ascii=False) + "\n").encode("utf-8")


class ServeStdinTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="zusage-serve-stdio-"))
        self.addCleanup(shutil.rmtree, str(self.root), True)
        for name in RUNTIME:
            shutil.copy2(REPO / name, self.root / name)
        (self.root / "config.json").write_text('{"pricing": {"fetch": false}}', encoding="utf-8")
        self.home = self.root / "home"
        self.home.mkdir()

    def serve(self, env, raw):
        return self.frames(env, raw, 1)[0]

    def frames(self, env, raw, count):
        """起一个 serve 子进程喂 count 行请求，返回逐行解析的快照帧。"""
        proc = subprocess.Popen(
            [sys.executable, "-B", str(self.root / "zusage.py"), "serve"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            env=env, cwd=str(self.root), creationflags=NO_WINDOW)
        try:
            out, err = proc.communicate(raw, timeout=60)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.communicate()
            raise
        self.assertEqual(proc.returncode, 0, err[-400:])
        self.assertEqual(out.count(b"\n"), count, "一个请求一行快照")
        return [json.loads(line) for line in out.decode("utf-8").splitlines()]

    @staticmethod
    def scoped_row(payload):
        return next(row for row in payload["recent"] if row.get("workspace_identity"))

    def seed_db(self):
        """隔离 HOME 下建一张带完整表结构的用量库（桌面帧的 speed_history / all_projects 才有数据源）。"""
        import sqlite3
        sys.path.insert(0, str(REPO))
        from tests.helpers.py_test_support import load_module
        schema = load_module("serve_stdio_schema", REPO / "tests/test_statusbar_rate.py").SCHEMA
        db = self.home / ".zcode" / "cli" / "db" / "db.sqlite"
        db.parent.mkdir(parents=True)
        con = sqlite3.connect(str(db))
        self.addCleanup(con.close)
        con.executescript(schema)
        con.execute("insert into session(id,title,project_id,directory) values ('s1','one','proj_repo','/repo')")
        con.execute("""insert into model_usage
            (id,session_id,turn_id,query_source,provider_id,model_id,status,
             started_at,first_token_at,completed_at,input_tokens,output_tokens,
             reasoning_tokens,cache_read_input_tokens,cache_creation_input_tokens)
            values ('a','s1','t1','main_turn','p','glm','completed',1000,1100,5000,100,300,0,0,0)""")
        con.commit()
        con.close()

    def test_non_ascii_workspace_identity_survives_legacy_stdio_encoding(self):
        env = isolated_env(self.home)
        env.update(LEGACY_STDIN)
        row = self.scoped_row(self.serve(env, request_bytes(IDENTITY)))
        self.assertEqual(row["workspace_identity"], IDENTITY)
        # 本用例没有配置任何远端目标：命中的是「目标未配置」这个作用域存根，不是「已配置但
        # 查询失败」——后者同样置 remote_missing，只看它没有区分力。
        self.assertEqual(row["remote_target"], "")
        self.assertEqual(row["remote_error"], "remote target not configured")
        self.assertTrue(row["remote_missing"])

    def test_push_rev_stable_within_process_and_fresh_per_process(self):
        """规则 27真子进程对照：同一常驻进程内缓存命中 rev 不变，
        换一个进程必换号（主进程据此保证新进程首帧全量）；lean 请求与远端子查询的 stdout
        既不带两个增强字段、也不带它们的 rev（契约不变）。"""
        self.seed_db()
        env = isolated_env(self.home)
        request = (json.dumps({"sids": ["s1"], "scopes": []}) + "\n").encode("utf-8")
        same = self.frames(env, request * 2, 2)
        self.assertIn("speed_history_rev", same[0])
        self.assertIn("all_projects_rev", same[0])
        self.assertEqual(same[0]["speed_history_rev"], same[1]["speed_history_rev"], "同进程缓存命中：rev 不变")
        self.assertEqual(same[0]["all_projects_rev"], same[1]["all_projects_rev"])
        other = self.frames(env, request, 1)[0]
        self.assertNotEqual(same[0]["speed_history_rev"], other["speed_history_rev"], "跨进程不重复")
        self.assertNotEqual(same[0]["all_projects_rev"], other["all_projects_rev"])
        lean = self.frames(env, (json.dumps({"sids": ["s1"], "scopes": [], "lean": True}) + "\n").encode("utf-8"), 1)[0]
        for key in ("speed_history", "speed_history_rev", "all_projects", "all_projects_rev"):
            self.assertNotIn(key, lean, "手机中继 lean 请求不带桌面增强字段及其 rev")
        child_env = dict(env)
        child_env["ZUSAGE_REMOTE_CHILD"] = "1"
        child = subprocess.run(
            [sys.executable, "-B", str(self.root / "zusage.py"), "json", '{"sids":["s1"],"scopes":[]}'],
            capture_output=True, env=child_env, cwd=str(self.root), timeout=60, creationflags=NO_WINDOW)
        self.assertEqual(child.returncode, 0, child.stderr[-400:])
        d = json.loads(child.stdout.decode("utf-8"))
        for key in ("speed_history", "speed_history_rev", "all_projects", "all_projects_rev"):
            self.assertNotIn(key, d, "远端子查询 stdout 契约不变")

    def live_serve(self, env):
        """起一个常驻 serve 子进程，返回 ask(payload)→帧 的交互句柄（since 是同进程内的
        缓存语义，必须对同一进程连续提问才能咬到省略路径）。"""
        proc = subprocess.Popen(
            [sys.executable, "-B", str(self.root / "zusage.py"), "serve"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            env=env, cwd=str(self.root), creationflags=NO_WINDOW)
        self.addCleanup(self._kill_proc, proc)

        def ask(payload):
            proc.stdin.write((json.dumps(payload) + "\n").encode("utf-8"))
            proc.stdin.flush()
            line = proc.stdout.readline()
            self.assertTrue(line, "serve 在响应前退出")
            return json.loads(line.decode("utf-8"))

        return ask

    @staticmethod
    def _kill_proc(proc):
        if proc.poll() is None:
            proc.kill()
        proc.communicate()

    def test_startup_prune_removes_dead_ready_records_and_never_touches_a_live_process(self):
        """全面热更新 3.0：serve 起进程时回收 ready 记录——进程已不在的删掉，还活着的原样留着，且不终止任何进程。
        Windows 上 os.kill(pid, 0) 对已消失的 pid 抛的是 OSError(WinError 87) 而不是 ProcessLookupError，曾被
        「没权限探测的按活着算」那条兜底吃掉：死记录永远不回收，只剩按份数截断（每日巡检 2026-12-25 WDA-482）。"""
        import time
        ready = self.root / ".main-gen" / "py-ready"
        ready.mkdir(parents=True)
        live = subprocess.Popen([sys.executable, "-I", "-c", "import time; time.sleep(120)"])
        self.addCleanup(self._kill_proc, live)
        dead = subprocess.Popen([sys.executable, "-I", "-c", "pass"])   # 立刻退出；随后放掉句柄，进程对象随之消失
        dead_pid = dead.pid
        dead.wait()
        del dead
        time.sleep(0.3)

        def record(pid, nonce):
            return json.dumps({"schema": 1, "proto": 1, "pid": pid, "nonce": nonce, "at": 1, "files": {}, "entry": "zusage.py",
                               "pyc": {}, "python": {}, "perf": False})
        live_rec = ready / ("%d-ab12cd34.json" % live.pid)
        dead_rec = ready / ("%d-0000beef.json" % dead_pid)
        other = ready / "notes.txt"
        live_rec.write_text(record(live.pid, "ab12cd34"), encoding="utf-8")
        dead_rec.write_text(record(dead_pid, "0000beef"), encoding="utf-8")
        other.write_text("not a record", encoding="utf-8")
        self.serve(isolated_env(self.home), b'{"sids": []}\n')   # 起一个真 serve：启动即写自己的记录并回收旧的
        time.sleep(0.5)
        self.assertIsNone(live.poll(), "还活着的进程不能被回收殃及")
        self.assertFalse(dead_rec.exists(), "进程已不在的记录被回收")
        self.assertTrue(live_rec.exists(), "还活着的进程的记录留着")
        self.assertEqual(other.read_text(encoding="utf-8"), "not a record", "不是记录的文件不碰")

    def test_serve_since_omits_unchanged_blocks(self):
        """按修订下发真子进程对照：serve 请求带 since 时
        修订未变的块只回 field_rev 省略块体；修订不同（真算换代）回新块与新 rev；since 形状
        非法一律当无 since（输出与不带 since 一致）。一次性 json 子命令不解析 since（硬边界）。"""
        import sqlite3
        import time as _time
        self.seed_db()
        env = isolated_env(self.home)
        ask = self.live_serve(env)
        base = {"sids": ["s1"], "scopes": []}
        full = ask(base)
        for field in ("speed_history", "speed_days", "all_projects"):
            self.assertIn(field, full)
            self.assertIsInstance(full.get(field + "_rev"), str)
        revs = {f: full[f + "_rev"] for f in ("speed_history", "speed_days", "all_projects")}
        # 修订未变：三个块体全部省略，_rev 原样返回（主进程据此回填）
        since = ask(dict(base, since=revs))
        for field in ("speed_history", "speed_days", "all_projects"):
            self.assertNotIn(field, since, "rev 未变的块体省略")
            self.assertEqual(since[field + "_rev"], revs[field])
        # 单字段 rev 不匹配：只有该块回全量（同值同对象同 rev），其余两块仍省略
        bogus = dict(revs, speed_history="bogus.rev")
        mixed = ask(dict(base, since=bogus))
        self.assertIn("speed_history", mixed)
        self.assertEqual(mixed["speed_history_rev"], revs["speed_history"], "数据未变时 rev 不因 since 落空而变")
        for field in ("speed_days", "all_projects"):
            self.assertNotIn(field, mixed)
        # 形状非法（非对象 / 空表 / 值非字符串 / 未知字段）一律当无 since：全量输出
        for bad in ("x", {}, {"speed_history": 1}, {"unknown_field": "r"}):
            frame = ask(dict(base, since=bad))
            self.assertIn("speed_history", frame, "非法 since 当无 since: %r" % (bad,))
        # 会话集合不同：三个块都是全库统一数据（rev 按库身份区分），rev 未变仍省略——
        # 「请求集合变化不复用」的仲裁在主进程 reqKey 门（规格 §1.3 规则 1），Python 端不重复判。
        other = ask({"sids": ["s2"], "scopes": [], "since": revs})
        self.assertNotIn("speed_history", other)
        # 真算换代：同进程内库写入新行使水位失效，TTL 过期后重算产出新对象 → 新 rev →
        # 带旧 since 的请求必须回全量新块（b)「修订不同：返回新块与新 rev」）
        db = self.home / ".zcode" / "cli" / "db" / "db.sqlite"
        con = sqlite3.connect(str(db))
        try:
            con.execute("""insert into model_usage
                (id,session_id,turn_id,query_source,provider_id,model_id,status,
                 started_at,first_token_at,completed_at,input_tokens,output_tokens)
                values ('b','s1','t2','main_turn','p','glm','completed',6000,6100,7000,50,70)""")
            con.commit()
        finally:
            con.close()
        _time.sleep(2.3)   # 越过 2s 缓存 TTL（_SPEED_HISTORY_TTL_MS/_AGG_TTL_MS），让水位失效生效
        recomputed = ask(dict(base, since=revs))
        new_revs = {}
        for field in ("speed_history", "speed_days", "all_projects"):
            self.assertIn(field, recomputed, "rev 已换代必须回全量块")
            self.assertNotEqual(recomputed[field + "_rev"], revs[field], "真算即换代（规则 27）")
            new_revs[field] = recomputed[field + "_rev"]
        # 换代后的新 rev 照常参与省略
        stable = ask(dict(base, since=new_revs))
        for field in ("speed_history", "speed_days", "all_projects"):
            self.assertNotIn(field, stable)
        # 一次性 json 子命令（legacySpawn 回退链）不解析 since：请求行带 since 也回全量
        child = subprocess.run(
            [sys.executable, "-B", str(self.root / "zusage.py"), "json",
             json.dumps(dict(base, since=revs))],
            capture_output=True, env=env, cwd=str(self.root), timeout=60, creationflags=NO_WINDOW)
        self.assertEqual(child.returncode, 0, child.stderr[-400:])
        one_shot = json.loads(child.stdout.decode("utf-8"))
        self.assertIn("speed_history", one_shot, "一次性 json 不吃 since（硬边界）")
        self.assertIn("speed_history_rev", one_shot)

    def test_serve_no_since_matches_one_shot_desktop_frame(self):
        """无 since 的 serve 帧与一次性 json 桌面帧同构（同门控同序列化）：剥掉跨进程必异的
        rev 串后逐字段相等——不带 since 的输出路径没有因增量协议引入任何形状漂移。
        （对改前基线的逐字节对照属开发期一次性验收，见 snapshot-revision-delta.md（git 历史） §4a。）"""
        self.seed_db()
        env = isolated_env(self.home)
        request = (json.dumps({"sids": ["s1"], "scopes": []}) + "\n").encode("utf-8")
        served = self.frames(env, request, 1)[0]
        child = subprocess.run(
            [sys.executable, "-B", str(self.root / "zusage.py"), "json", '{"sids":["s1"],"scopes":[]}'],
            capture_output=True, env=env, cwd=str(self.root), timeout=60, creationflags=NO_WINDOW)
        self.assertEqual(child.returncode, 0, child.stderr[-400:])
        one_shot = json.loads(child.stdout.decode("utf-8"))
        self.assertEqual(sorted(served.keys()), sorted(one_shot.keys()), "顶层键集合一致")
        for key in served:
            if key.endswith("_rev"):
                continue   # rev 绑定进程随机量（规则 27），跨进程必异
            self.assertEqual(served[key], one_shot[key], "字段 %s 逐值一致" % key)

    def test_malformed_utf8_request_is_replaced_not_fatal(self):
        """畸形字节按 U+FFFD 替换后照常回一帧快照，读循环不被击穿（errors="replace"）。"""
        env = isolated_env(self.home)
        env.update(LEGACY_STDIN)
        raw = request_bytes("remote:ssh:u@h:/home/__BAD__/x").replace(b"__BAD__", b"\xff\xfe")
        row = self.scoped_row(self.serve(env, raw))
        self.assertEqual(row["workspace_identity"], "remote:ssh:u@h:/home/\ufffd\ufffd/x")

    def test_identity_round_trips_under_utf8_mode(self):
        """对照组：解释器处于 UTF-8 模式时入站本来就正确，出站链路本身没有问题。"""
        env = isolated_env(self.home)
        env["PYTHONUTF8"] = "1"
        row = self.scoped_row(self.serve(env, request_bytes(IDENTITY)))
        self.assertEqual(row["workspace_identity"], IDENTITY)


if __name__ == "__main__":
    unittest.main()
