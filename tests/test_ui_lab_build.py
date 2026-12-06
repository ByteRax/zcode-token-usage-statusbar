#!/usr/bin/env python3
"""UI Lab 生成器与分发隔离的契约（ui-design-system.md（git 历史） §13；docs/ui/DESIGN.md）。

- `ui_lab_build.py --check`：重新生成 docs/ui/ui-lab.html 并与仓库里的逐字节比较（含被 Lab 加载的生产文件指纹）；
- 换时区再核对一次：生成只依赖冻结时钟与 TZ=UTC，与开发机时区无关；
- 写出前的硬闸：帧里出现非合成会话就终止（第一版生成器曾因查询库按导入时的 HOME 定库而读到真实库）；
- 分发隔离：docs/ui 不在任何分发清单里；check_all 的一致性段跑这条校验；docs/ui 里的相对链接都能解析。"""
import ast
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

GEN = load_module("ui_lab_build_under_test", ROOT / "scripts" / "ui_lab_build.py")
CHECK_ALL = load_module("check_all_under_test", ROOT / "scripts" / "check_all.py")


def manifest_entries():
    tree = ast.parse((ROOT / "sync_plugin.py").read_text(encoding="utf-8"))
    names = {"FILES", "PLUGIN_ONLY_FILES", "STANDALONE_RUNTIME_FILES", "PLUGIN_RUNTIME_FILES", "COLD_FILES",
             "RESTART_HASH_FILES", "RELEASE_PLUGIN_FILES", "RELEASE_ZIP_FILES"}
    out = set()
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(getattr(t, "id", None) in names for t in node.targets):
            try:
                value = ast.literal_eval(node.value)
            except ValueError:
                continue
            if isinstance(value, (list, tuple, set, frozenset)):
                out.update(str(x) for x in value)
    return out


class UiLabBuildTests(unittest.TestCase):
    def test_generated_page_is_in_sync(self):
        r = subprocess.run([sys.executable, "-B", str(ROOT / "scripts" / "ui_lab_build.py"), "--check"],
                           capture_output=True, text=True, encoding="utf-8", cwd=str(ROOT), timeout=240, env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1"))
        self.assertEqual(r.returncode, 0, r.stdout[-400:] + r.stderr[-400:])
        self.assertIn("ui_lab_build: 生成文件与源码同步", r.stdout)

    def test_check_ignores_developer_timezone(self):
        env = dict(os.environ, TZ="Asia/Shanghai", PYTHONDONTWRITEBYTECODE="1")
        r = subprocess.run([sys.executable, "-B", str(ROOT / "scripts" / "ui_lab_build.py"), "--check"],
                           capture_output=True, text=True, encoding="utf-8", cwd=str(ROOT), timeout=240, env=env)
        self.assertEqual(r.returncode, 0, r.stdout[-400:] + r.stderr[-400:])

    def test_frame_gate_rejects_anything_not_synthetic(self):
        base = {"session": {"sid": GEN.MAIN_SID, "turns": 3}, "known_sids": [GEN.MAIN_SID], "recent": [{"sid": GEN.MAIN_SID, "turns": 3}],
                "speed_history": {"sids": [GEN.MAIN_SID]}}
        GEN._assert_synthetic(base)                                   # 纯合成帧放行
        GEN._assert_synthetic({"session": {"sid": "", "turns": 0}, "known_sids": [GEN.MAIN_SID], "recent": [{"sid": GEN.MAIN_SID, "turns": 0}]})   # 空库空壳放行
        for bad, why in (
                (dict(base, session={"sid": "sess_real_user_session", "turns": 9}), "顶层会话不是合成主会话"),
                (dict(base, known_sids=[GEN.MAIN_SID, "sess_elsewhere"]), "known_sids 混入别的会话"),
                (dict(base, recent=[{"sid": "sess_elsewhere", "turns": 1}]), "recent 混入别的会话"),
                (dict(base, speed_history={"sids": ["sess_elsewhere"]}), "speed_history 混入别的会话")):
            with self.assertRaises(SystemExit, msg=why):
                GEN._assert_synthetic(bad)

    def test_frame_gate_stops_a_database_with_foreign_sessions(self):
        """端到端硬闸：合成库里混进一个别的会话时，取帧子进程拿到的帧会被拒，不返回任何数据。

        断言的是「硬闸拒绝」而不是「任意 SystemExit」：取帧子进程自己启动失败（Windows 上只给 HOME 时
        `Path.home()` 抛错）同样以 SystemExit 冒出来，只断言异常类型的话这条用例就是假绿。"""
        import sqlite3
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp) / "home"
            db = home / ".zcode" / "cli" / "db" / "db.sqlite"
            GEN.make_db(str(db), "normal")
            con = sqlite3.connect(str(db))
            try:
                con.execute("insert into session(id,title,project_id,directory) values ('sess_someone_else','x','p','/p')")
                # 只在 session 表里登记还不够：帧的 recent 只列有用量行的会话，所以给这个外部会话一条请求
                con.execute("insert into model_usage(id,session_id,turn_id,query_source,provider_id,model_id,status,started_at,first_token_at,"
                            "completed_at,input_tokens,output_tokens,computed_total_tokens) values "
                            "('fx1','sess_someone_else','t1','main_turn','p','m','completed',1000,1100,2000,10,5,15)")
                con.commit()
            finally:
                con.close()
            with self.assertRaises(SystemExit) as cm:
                GEN._frame(str(home))
            code = str(cm.exception.code)
            # 只认 _assert_synthetic 的稳定前缀；「frame worker failed」「refusing: …」都是子进程自己没走完
            self.assertTrue(code.startswith("synthetic gate: "), code)

    def test_frame_worker_resolves_the_synthetic_home_on_every_platform(self):
        """取帧子进程在净化环境里也必须定位得到合成 HOME：Windows 的 `Path.home()` 不读 `HOME`
        （先 USERPROFILE，再 HOMEDRIVE+HOMEPATH），只给 HOME 时子进程导入查询库即抛
        Could not determine home directory——`--check` 与 check_all 的一致性段整段中断。"""
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp) / "home"
            GEN.make_db(str(home / ".zcode" / "cli" / "db" / "db.sqlite"), "normal")
            frame = GEN._frame(str(home))
            self.assertEqual(frame["session"]["sid"], GEN.MAIN_SID)
            self.assertIn(GEN.MAIN_SID, frame.get("known_sids") or [])

    def test_frame_worker_runs_with_a_scrubbed_environment(self):
        """取帧子进程只拿到 HOME / TZ / PATH（Windows 另带同一目录的 USERPROFILE，并透传 SystemRoot、把 TEMP / TMP
        钉到合成目录）：不继承任何 ZCODE_* / ZUSAGE_*，发现不了插件配置与真实库。"""
        src = (ROOT / "scripts" / "ui_lab_build.py").read_text(encoding="utf-8")
        self.assertIn('env = {"HOME": home, "TZ": "UTC", "PATH": os.defpath, "PYTHONDONTWRITEBYTECODE": "1"}', src)
        self.assertIn('if os.name == "nt":\n        env["USERPROFILE"] = home', src)
        self.assertIn('if os.environ.get("SystemRoot"):\n            env["SystemRoot"] = os.environ["SystemRoot"]', src)
        self.assertIn('env["TEMP"] = env["TMP"] = os.path.dirname(home)', src)
        self.assertIn("refusing: query library resolved a database outside the synthetic HOME", src)

    def test_docs_ui_is_not_distributed(self):
        entries = manifest_entries()
        self.assertTrue(entries, "分发清单没解析出来")
        self.assertEqual([e for e in entries if e.startswith("docs/") or e.startswith("tests/speed-tooltip-host")], [])
        for rel in ("docs/ui/ui-lab.html", "docs/ui/src/ui-lab.src.html", "docs/ui/src/ui-lab.gallery.js", "scripts/ui_lab_build.py",
                    "scripts/ui_visual_accept.cjs", "docs/ui/DESIGN.md", "docs/ui/MIGRATION-STATUS.md"):
            self.assertTrue((ROOT / rel).is_file(), rel + " 不存在")

    def test_check_all_runs_the_lab_check(self):
        cmds = CHECK_ALL.consistency_commands()
        self.assertIn(("一致性", "ui_lab_build.py --check", [sys.executable, "-B", "scripts/ui_lab_build.py", "--check"], "ui_lab_build"), cmds)

    def test_lab_source_placeholders_and_sandbox_db(self):
        src = (ROOT / "docs/ui/src/ui-lab.src.html").read_text(encoding="utf-8")
        for marker in ("<!--@HOST_STYLES-->", "/*@ZU_LAB*/", "/*@GALLERY_JS*/"):
            self.assertEqual(src.count(marker), 1, marker)
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "home" / ".zcode" / "cli" / "db" / "db.sqlite"
            info = GEN.make_db(str(db), "normal")
            self.assertGreater(info["requests"], 30)
            import sqlite3
            con = sqlite3.connect(str(db))
            try:
                sids = {r[0] for r in con.execute("select id from session")}
                self.assertEqual(sids, {GEN.MAIN_SID, "sess_other", "sess_old", GEN.SUB_A, GEN.SUB_B})
                self.assertEqual(len(GEN.SUB_A), 56)
            finally:
                con.close()


class DocsLinkTests(unittest.TestCase):
    def test_relative_links_in_docs_ui_resolve(self):
        for md in sorted((ROOT / "docs" / "ui").glob("*.md")):
            text = md.read_text(encoding="utf-8")
            for target in re.findall(r"\]\(([^)\s]+)\)", text):
                if re.match(r"^[a-z]+:", target) or target.startswith("#"):
                    continue
                path = target.split("#", 1)[0]
                self.assertTrue((md.parent / path).exists(), "%s 里的链接打不开：%s" % (md.name, target))


if __name__ == "__main__":
    unittest.main()
