# -*- coding: utf-8 -*-
"""scripts/manage_supporters.py（维护者鸣谢名单 CLI）的数据层测试。

- 用 tests/fixtures/supporters/ 的固定向量对校验核心做对拍：valid-* 全过、
  invalid-* 全拒、pair-* 版本链组按语义拒绝或接受。
- CLI 生命周期 init→add→edit→remove→prepare：revision 单调、匿名互斥、
  原子写（rename 抛错时旧文件不动、无 tmp 残留）。
- 固定测试时钟：全部走 main(argv, now=...) 可注入参数，不用 free-run 的真实
  时钟——夹具 updatedAt 集中在 2026-12-05～12-08，若按真实时钟跑到
  2026-12-09 00:00 后仍成立，但跨月/跨日边界不该由墙钟决定（memory 教训：
  new_sessions 夹具用 now−1h 当「今天」会在午夜翻转假红）。NOW 取
  2026-12-08T14:00Z，晚于全部夹具时间戳（含 pair-rev4 的 12-08T13:00）。
- demo 隔离：工作包 contracts/supporters.demo.json 作为校验输入必须通过；
  其人名/ID 动态提取后断言运行时分发面（overlay.js、src/、根域 cjs、
  plugins/、scripts/、docs/）零出现。注意 tests/fixtures/supporters/valid-nine
  与演示文档字节相同——名单向量刻意复用同一组合成假名，隔离边界是
  「源码与分发面」，不是测试夹具（见 specs/supporters.md §6）。
"""
import contextlib
import datetime as dt
import io
import json
import os
import subprocess
import sys
import tempfile
import unicodedata
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

manage = load_module("manage_supporters_under_test", ROOT / "scripts" / "manage_supporters.py")

FIXTURES = ROOT / "tests" / "fixtures" / "supporters"
DEMO = Path("/Users/hmey/Downloads/RaxBox-Supporters-Goal/contracts/supporters.demo.json")
NOW = dt.datetime(2026, 12, 8, 14, 0, 0, tzinfo=dt.timezone.utc)
# 运行时分发面：demo 名单不允许出现在其中任何文件（tests/fixtures 明确豁免，
# 那是向量库；.git/promo/包管理目录跳过）。
DIST_SCAN_DIRS = ("src", "plugins", "scripts", "docs", "skill", "commands", "hooks")
DIST_SCAN_SUFFIX = (".js", ".cjs", ".py", ".html", ".json", ".md")


def run_cli(*argv, now=NOW):
    """进程内跑 CLI 并捕获输出，返回 (exit_code, stdout, stderr)。"""
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = manage.main(list(argv), now=now)
    return code, out.getvalue(), err.getvalue()


def read(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def init_file(directory, name="work.json"):
    """在临时目录里 init 一份空种子，返回文件路径。"""
    path = Path(directory) / name
    code, _, err = run_cli("init", "--out", str(path))
    assert code == 0, err
    return path


class SupportersFixtureVectorTests(unittest.TestCase):
    """28 份固定向量：校验核心的通过/拒绝/版本链对拍。"""

    def test_valid_fixtures_pass(self):
        for path in sorted(FIXTURES.glob("valid-*.json")):
            with self.subTest(fixture=path.name):
                code, out, err = run_cli("validate", str(path))
                self.assertEqual(code, 0, err)
                self.assertTrue(out.startswith("VALID: "), out)
                self.assertEqual(err, "")

    @staticmethod
    def _flat_values(value):
        """递归收集夹具里的字符串与小数值（名字、id、月份、URL、金额），断言报错不回显。"""
        out = []
        if isinstance(value, str):
            out.append(value)
        elif isinstance(value, float):
            out.append(repr(value))
        elif isinstance(value, dict):
            for item in value.values():
                out.extend(SupportersFixtureVectorTests._flat_values(item))
        elif isinstance(value, list):
            for item in value:
                out.extend(SupportersFixtureVectorTests._flat_values(item))
        return out

    def test_invalid_fixtures_rejected_without_leaking_content(self):
        for path in sorted(FIXTURES.glob("invalid-*.json")):
            with self.subTest(fixture=path.name):
                code, out, err = run_cli("validate", str(path))
                self.assertEqual(code, 1, f"{path.name} 应拒绝：{out}")
                self.assertEqual(out, "")
                self.assertTrue(err.startswith("INVALID: "), err)
                # 只给原因类别，不回显输入内容（尖括号载荷、泄露名、正文片段、字段值）。
                self.assertNotIn("<script>", err)
                self.assertNotIn("泄露", err)
                try:
                    values = self._flat_values(json.loads(path.read_text(encoding="utf-8")))
                except (json.JSONDecodeError, UnicodeDecodeError):
                    values = []   # 截断/坏编码夹具本身解析不了，值断言无从提取
                for needle in values:
                    if len(needle) >= 4:   # 单字符值会撞上英文类别词（"a" in "invalid"），不作泄露判据
                        self.assertNotIn(needle, err)

    def test_pair_chains_accept_and_reject(self):
        rev3a = FIXTURES / "pair-rev3-a.json"
        rev3b_same_diff = FIXTURES / "pair-rev3-b-SAMEDIFF.json"
        rev3a_newer = FIXTURES / "pair-rev3-a-newer.json"
        rev4_next = FIXTURES / "pair-rev4-next-ROLLBACK.json"
        rev5_prev = FIXTURES / "pair-rev5-prev.json"
        accepts = (
            ("单文件合法", rev4_next, None),
            ("同 revision 同内容可重发", rev3a, rev3a),
            ("更高 revision 更新时间前进", rev4_next, rev3a),
        )
        rejects = (
            ("revision 回滚（3<4）", rev3a, rev4_next),
            ("revision 回滚（3<5）", rev3a, rev5_prev),
            ("同 revision 内容不同", rev3b_same_diff, rev3a),
            ("updatedAt 回退（12-06<12-07）", rev3a_newer, rev3a),
        )
        for label, snapshot, previous in accepts:
            with self.subTest(case=label):
                argv = ["validate", str(snapshot)]
                if previous is not None:
                    argv += ["--previous", str(previous)]
                code, out, err = run_cli(*argv)
                self.assertEqual(code, 0, err)
                self.assertTrue(out.startswith("VALID: "), out)
        for label, snapshot, previous in rejects:
            with self.subTest(case=label):
                code, out, err = run_cli("validate", str(snapshot), "--previous", str(previous))
                self.assertEqual(code, 1, f"{label} 应拒绝：{out}")
                self.assertEqual(out, "")
                self.assertTrue(err.startswith("INVALID: "), err)


class SupportersAvatarDualNameTests(unittest.TestCase):
    """头像 URL 双名白名单（RaxBox 改名 R2/A07）：AVATAR_URL_RE 同时认旧仓名与 RaxBox，
    owner 钉死 ByteRax、origin 钉死 raw.githubusercontent.com、文件名 RE 不变；
    相似 owner/仓名、编码分隔符、非 webp 一律拒绝。与 domain-supporters.cjs 的
    validAvatarUrl 联测（同一组 fixtures 两侧对拍）。"""

    @staticmethod
    def _doc(avatar):
        return {
            "schemaVersion": 1, "revision": 3, "updatedAt": "2026-12-08T10:00:00Z",
            "supporters": [{"id": "00000000-0000-4000-8000-0000000000e1",
                            "anonymous": False, "name": "x", "month": None, "avatar": avatar}],
        }

    def test_legacy_and_new_repo_urls_accept(self):
        for repo in ("zcode-token-usage-statusbar", "RaxBox"):
            with self.subTest(repo=repo):
                count = manage.validate(self._doc(
                    f"https://raw.githubusercontent.com/ByteRax/{repo}/supporters-data/assets/x.webp"), now=NOW)
                self.assertEqual(count, 1)

    def test_similar_owner_repo_encoding_and_extension_rejected(self):
        bad = (
            "https://raw.githubusercontent.com/ByteRaxx/zcode-token-usage-statusbar/supporters-data/assets/x.webp",
            "https://raw.githubusercontent.com/ByteRaxx/RaxBox/supporters-data/assets/x.webp",
            "https://raw.githubusercontent.com/ByteRax/RaxBoxx/supporters-data/assets/x.webp",
            "https://raw.githubusercontent.com/ByteRax/raxbox/supporters-data/assets/x.webp",
            "https://raw.githubusercontent.com/ByteRax%2Fzcode-token-usage-statusbar/supporters-data/assets/x.webp",
            "https://raw.githubusercontent.com/ByteRax/RaxBox%2Fsupporters-data/assets/x.webp",
            "https://raw.githubusercontent.com/ByteRax/RaxBox/supporters-data/assets/x.png",
            "https://evil.example/ByteRax/RaxBox/supporters-data/assets/x.webp",
        )
        for url in bad:
            with self.subTest(url=url):
                with self.assertRaises(manage.SupportersError):
                    manage.validate(self._doc(url), now=NOW)

    def test_avatar_url_prefix_generation_stays_legacy_in_a_phase(self):
        """A 阶段生成前缀保持旧名（B 阶段才翻新名）：avatar_url_for 仍产出旧名 URL。"""
        self.assertEqual(
            manage.avatar_url_for("x.webp"),
            "https://raw.githubusercontent.com/ByteRax/zcode-token-usage-statusbar/supporters-data/assets/x.webp")


class SupportersCliLifecycleTests(unittest.TestCase):
    """init→add→edit→remove→prepare 生命周期与写盘纪律。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="supporters-cli-test-")
        self.dir = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def test_init_seed_is_empty_revision_zero(self):
        path = self.dir / "seed.json"
        code, out, err = run_cli("init", "--out", str(path))
        self.assertEqual(code, 0, err)
        doc = read(path)
        self.assertEqual(set(doc), {"schemaVersion", "revision", "updatedAt", "supporters"})
        self.assertEqual(doc["schemaVersion"], 1)
        self.assertEqual(doc["revision"], 0)
        self.assertEqual(doc["supporters"], [])
        self.assertRegex(doc["updatedAt"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
        self.assertIn("revision 0", out)
        self.assertTrue(out.endswith(f"wrote: {path}\n"))

    def test_add_named_and_anonymous_bump_revision_monotonically(self):
        path = init_file(self.dir)
        code, out, _ = run_cli("add", "--file", str(path), "--name", " 明星 supporter ", "--month", "2026-12")
        self.assertEqual(code, 0, out)
        self.assertIn("0 → 1 entries", out)
        doc = read(path)
        self.assertEqual(doc["revision"], 1)
        # 具名行：NFC 归一后 trim，长度按码点。
        self.assertEqual(doc["supporters"][0]["name"], "明星 supporter")
        self.assertEqual(doc["supporters"][0]["month"], "2026-12")
        first_id = doc["supporters"][0]["id"]
        self.assertIn(first_id[:8], out)

        code, out, _ = run_cli("add", "--file", str(path), "--anonymous")
        self.assertEqual(code, 0, out)
        self.assertIn("1 → 2 entries", out)
        doc = read(path)
        self.assertEqual(doc["revision"], 2)
        self.assertEqual(doc["supporters"][1], {
            "id": mock.ANY, "anonymous": True, "name": None, "month": None,
        })
        # 链上对拍：新文件对旧基线永远合法。
        prev = self.dir / "prev.json"
        prev.write_bytes(path.read_bytes())
        code, _, err = run_cli("add", "--file", str(path), "--name", "第二位", "--month", "2026-11")
        self.assertEqual(code, 0, err)
        code, out, err = run_cli("validate", str(path), "--previous", str(prev))
        self.assertEqual(code, 0, err)
        self.assertIn("VALID: 3 public entries", out)

    def test_add_rejects_anonymous_with_month_and_duplicate_id(self):
        path = init_file(self.dir)
        code, _, err = run_cli("add", "--file", str(path), "--anonymous", "--month", "2026-12")
        self.assertEqual(code, 1)
        self.assertIn("anonymous", err)
        code, _, err = run_cli("add", "--file", str(path), "--name", "甲")
        self.assertEqual(code, 0)
        fixed_id = "12345678-1234-4abc-9def-123456789abc"
        code, _, err = run_cli("add", "--file", str(path), "--name", "乙", "--id", fixed_id.upper())
        self.assertEqual(code, 0, err)  # UUIDv4 大写输入归一化接受
        doc = read(path)
        self.assertEqual(doc["supporters"][1]["id"], fixed_id)
        before = path.read_bytes()
        code, _, err = run_cli("add", "--file", str(path), "--name", "丙", "--id", fixed_id)
        self.assertEqual(code, 1)
        self.assertIn("duplicate", err)
        self.assertEqual(path.read_bytes(), before, "拒绝时不得落盘")

    def test_add_rejects_future_month_and_bad_id_without_write(self):
        path = init_file(self.dir)
        before = path.read_bytes()
        code, _, err = run_cli("add", "--file", str(path), "--name", "未来人", "--month", "2026-13")
        self.assertEqual(code, 1)
        self.assertIn("month", err)
        code, _, err = run_cli("add", "--file", str(path), "--name", "未来人", "--month", "2027-01")
        self.assertEqual(code, 1)  # 晚于 updatedAt 所在月
        code, _, err = run_cli("add", "--file", str(path), "--name", "坏ID", "--id", "not-a-uuid")
        self.assertEqual(code, 1)
        self.assertIn("uuid", err.lower())
        self.assertEqual(path.read_bytes(), before)

    def test_edit_and_remove_semantics(self):
        path = init_file(self.dir)
        run_cli("add", "--file", str(path), "--name", "老名字", "--month", "2026-10")
        doc = read(path)
        target = doc["supporters"][0]["id"]

        code, out, err = run_cli("edit", "--file", str(path), "--id", target, "--name", "新名字")
        self.assertEqual(code, 0, err)
        doc = read(path)
        self.assertEqual(doc["revision"], 2)
        self.assertEqual(doc["supporters"][0]["name"], "新名字")

        # 无变更不递增。
        before = path.read_bytes()
        code, _, err = run_cli("edit", "--file", str(path), "--id", target, "--name", "新名字")
        self.assertEqual(code, 1)
        self.assertIn("nothing to change", err)
        self.assertEqual(path.read_bytes(), before)

        # 转 anonymous：name/month 强制双 null；不得同时给 month。
        code, _, err = run_cli("edit", "--file", str(path), "--id", target,
                               "--anonymous", "--month", "2026-12")
        self.assertEqual(code, 1)
        code, out, err = run_cli("edit", "--file", str(path), "--id", target, "--anonymous")
        self.assertEqual(code, 0, err)
        doc = read(path)
        self.assertEqual(doc["supporters"][0],
                         {"id": target, "anonymous": True, "name": None, "month": None})

        # 匿名行具名化：不传 month 则保持 null；--month-clear 可清月。
        run_cli("add", "--file", str(path), "--name", "带月", "--month", "2026-11")
        doc = read(path)
        named_id = doc["supporters"][1]["id"]
        code, _, err = run_cli("edit", "--file", str(path), "--id", named_id, "--month-clear")
        self.assertEqual(code, 0, err)
        self.assertIsNone(read(path)["supporters"][1]["month"])
        self.assertEqual(read(path)["revision"], 5)

        # remove：撤回语义，revision 继续 +1，名单缩回。
        code, out, err = run_cli("remove", "--file", str(path), "--id", named_id)
        self.assertEqual(code, 0, err)
        self.assertIn("2 → 1 entries", out)
        doc = read(path)
        self.assertEqual(doc["revision"], 6)
        self.assertEqual([row["id"] for row in doc["supporters"]], [target])
        code, _, err = run_cli("remove", "--file", str(path), "--id", named_id)
        self.assertEqual(code, 1)
        self.assertIn("not found", err)

    def test_amount_add_edit_guards_and_chain(self):
        """v912：金额可选键。>0、≤1000000、≤2 位小数；整数归一存 int；匿名拒；clear 置 null。"""
        path = init_file(self.dir)
        code, _, err = run_cli("add", "--file", str(path), "--name", "甲方",
                               "--month", "2026-12", "--amount", "20.00")
        self.assertEqual(code, 0, err)
        doc = read(path)
        self.assertEqual(doc["supporters"][0]["amount"], 20, "整数值归一为 int")
        self.assertEqual(list(doc["supporters"][0]),
                         ["id", "anonymous", "name", "month", "amount"], "canonical 键序")
        target = doc["supporters"][0]["id"]
        # 两位小数保留；与「无金额行」共存合法。
        code, _, err = run_cli("add", "--file", str(path), "--name", "乙方", "--amount", "19.99")
        self.assertEqual(code, 0, err)
        self.assertEqual(read(path)["supporters"][1]["amount"], 19.99)
        # 匿名行拒金额。
        code, _, err = run_cli("add", "--file", str(path), "--anonymous", "--amount", "20")
        self.assertEqual(code, 1)
        self.assertIn("anonymous", err)
        # 坏值拒且不落盘：三位小数、零、负数、超上界、非数。
        before = path.read_bytes()
        for bad in ("66.666", "0", "-20", "1000000.01", "abc"):
            code, _, err = run_cli("add", "--file", str(path), "--name", "坏金额", "--amount", bad)
            self.assertEqual(code, 1, bad)
            self.assertIn("amount", err)
        self.assertEqual(path.read_bytes(), before, "坏金额不得落盘")
        # 同值 no-op；clear 置 null 落盘。
        code, _, err = run_cli("edit", "--file", str(path), "--id", target, "--amount", "20")
        self.assertEqual(code, 1, "同额 no-op")
        self.assertIn("nothing to change", err)
        code, _, err = run_cli("edit", "--file", str(path), "--id", target, "--amount-clear")
        self.assertEqual(code, 0, err)
        self.assertIsNone(read(path)["supporters"][0]["amount"])
        # 带金额行转匿名须先 clear（与 avatar 两步同款），直接转拒。
        doc = read(path)
        rich_id = doc["supporters"][1]["id"]
        code, _, err = run_cli("edit", "--file", str(path), "--id", rich_id, "--anonymous")
        self.assertEqual(code, 1)
        code, _, err = run_cli("edit", "--file", str(path), "--id", rich_id, "--amount-clear")
        self.assertEqual(code, 0, err)
        code, _, err = run_cli("edit", "--file", str(path), "--id", rich_id, "--anonymous")
        self.assertEqual(code, 0, err)
        # 链上对拍：上一版无金额、新版带金额，换代合法。
        code, _, err = run_cli("add", "--file", str(path), "--name", "丙方", "--amount", "88.8")
        self.assertEqual(code, 0, err)
        prev = self.dir / "prev.json"
        prev.write_text(json.dumps({"schemaVersion": 1, "revision": 1,
                                    "updatedAt": "2026-12-08T10:00:00Z",
                                    "supporters": [{"id": "12345678-1234-4abc-9def-123456789abc",
                                                    "anonymous": False, "name": "旧基线", "month": None}]},
                                   ensure_ascii=False), encoding="utf-8")
        code, out, err = run_cli("validate", str(path), "--previous", str(prev))
        self.assertEqual(code, 0, err)

    def test_same_name_different_ids_coexist(self):
        path = init_file(self.dir)
        run_cli("add", "--file", str(path), "--name", "同名人")
        run_cli("add", "--file", str(path), "--name", "同名人", "--month", "2026-12")
        code, out, _ = run_cli("validate", str(path))
        self.assertEqual(code, 0, out)
        self.assertIn("VALID: 2 public entries", out)
        doc = read(path)
        self.assertNotEqual(doc["supporters"][0]["id"], doc["supporters"][1]["id"])

    def test_name_rule_edges_on_add(self):
        path = init_file(self.dir)
        # NFD 输入归一化为 NFC 后入库（同一词的两种字节形态，入库只留 NFC）。
        nfd_name = unicodedata.normalize("NFD", "école")
        self.assertNotEqual(nfd_name, unicodedata.normalize("NFC", "école"))
        run_cli("add", "--file", str(path), "--name", nfd_name)
        doc = read(path)
        self.assertEqual(doc["supporters"][0]["name"], unicodedata.normalize("NFC", "école"))
        # 48 码点可过（区分码点与 UTF-16 长度：emoji 代理对只算 1 个码点）。
        run_cli("add", "--file", str(path), "--name", "🦀" * 16 + "a" * 32)
        # 49 码点拒。
        before = path.read_bytes()
        code, _, err = run_cli("add", "--file", str(path), "--name", "a" * 49)
        self.assertEqual(code, 1)
        self.assertIn("name", err)
        # 尖括号与控制字符拒；ZWJ 例外可过。
        code, _, _ = run_cli("add", "--file", str(path), "--name", "<脚本>")
        self.assertEqual(code, 1)
        code, _, _ = run_cli("add", "--file", str(path), "--name", "a\u0007b")
        self.assertEqual(code, 1)
        self.assertEqual(path.read_bytes(), before, "拒绝项不得落盘")
        code, _, err = run_cli("add", "--file", str(path), "--name", "家\u200d族")
        self.assertEqual(code, 0, err)

    def test_atomic_write_failure_preserves_old_file(self):
        path = init_file(self.dir)
        run_cli("add", "--file", str(path), "--name", "原住民")
        before = path.read_bytes()
        with mock.patch("os.replace", side_effect=OSError("rename blocked")):
            with contextlib.redirect_stderr(io.StringIO()) as err:
                code = manage.main(["add", "--file", str(path), "--name", "新住民"], now=NOW)
        self.assertEqual(code, 1)
        self.assertIn("rename blocked", err.getvalue())
        self.assertEqual(path.read_bytes(), before, "rename 失败不得破坏旧文件")
        leftovers = [p.name for p in self.dir.iterdir() if p.name != path.name]
        self.assertEqual(leftovers, [], "写失败的临时文件必须清理")
        # 解除故障后同一操作成功；失败的 add 没有消耗 revision。
        code, _, err = run_cli("add", "--file", str(path), "--name", "新住民")
        self.assertEqual(code, 0, err)
        self.assertEqual(read(path)["revision"], 2)

    def test_prepare_writes_candidate_and_prints_next_revision(self):
        path = init_file(self.dir)
        run_cli("add", "--file", str(path), "--name", "候选", "--month", "2026-12")
        out_path = self.dir / "candidate.json"
        code, out, err = run_cli("prepare", "--file", str(path), "--out", str(out_path))
        self.assertEqual(code, 0, err)
        self.assertIn("next revision: 2", out)
        self.assertIn(read(path)["updatedAt"], out)
        self.assertTrue(out_path.is_file())
        self.assertEqual(out_path.read_bytes(), path.read_bytes())
        # 坏输入不写候选。
        bad = self.dir / "bad.json"
        bad.write_text('{"schemaVersion":2}', encoding="utf-8")
        bad_out = self.dir / "nope.json"
        code, _, err = run_cli("prepare", "--file", str(bad), "--out", str(bad_out))
        self.assertEqual(code, 1)
        self.assertFalse(bad_out.exists())

    def test_missing_file_and_missing_id_fail_cleanly(self):
        code, _, err = run_cli("validate", str(self.dir / "absent.json"))
        self.assertEqual(code, 1)
        # validate 命令的输出纪律：无论缺文件还是坏内容，stderr 一律 INVALID 前缀。
        self.assertTrue(err.startswith("INVALID: "), err)
        path = init_file(self.dir)
        code, _, err = run_cli("edit", "--file", str(path), "--id",
                               "12345678-1234-4abc-9def-123456789abc", "--name", "无")
        self.assertEqual(code, 1)
        self.assertIn("not found", err)

    def test_subprocess_smoke_real_clock(self):
        """argv 接线冒烟：真实时钟子进程跑 init→add→validate。"""
        with tempfile.TemporaryDirectory(prefix="supporters-cli-proc-") as tmp:
            tool = ROOT / "scripts" / "manage_supporters.py"
            path = Path(tmp) / "work.json"
            first = subprocess.run([sys.executable, "-B", str(tool), "init", "--out", str(path)],
                                   capture_output=True, text=True, timeout=60)
            self.assertEqual(first.returncode, 0, first.stderr)
            second = subprocess.run(
                [sys.executable, "-B", str(tool), "add", "--file", str(path),
                 "--name", "子进程冒烟", "--month", dt.datetime.now(dt.timezone.utc).strftime("%Y-%m")],
                capture_output=True, text=True, timeout=60)
            self.assertEqual(second.returncode, 0, second.stderr)
            self.assertIn("0 → 1 entries", second.stdout)
            third = subprocess.run([sys.executable, "-B", str(tool), "validate", str(path)],
                                   capture_output=True, text=True, timeout=60)
            self.assertEqual(third.returncode, 0, third.stderr)
            self.assertEqual(third.stdout, "VALID: 1 public entries\n")



    def test_edit_avatar_writes_key_into_file(self):
        """v690 回归：canonical() 按 ROW_KEY_ORDER 重建行时曾无声剥掉 avatar 键——
        edit --avatar 成功返回≠键真在文件里，必须读盘断言。"""
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("Pillow unavailable")
        work = self.dir / "av.json"
        img = self.dir / "pic.jpg"
        Image.new("RGB", (300, 200), (10, 160, 90)).save(str(img))   # JPEG 无 alpha 通道
        code, _, err = run_cli("init", "--out", str(work))
        self.assertEqual(code, 0, err)
        code, _, err = run_cli("add", "--file", str(work), "--name", "甲", "--month", "2026-12")
        self.assertEqual(code, 0, err)
        row_id = read(work)["supporters"][0]["id"]
        code, _, err = run_cli("edit", "--file", str(work), "--id", row_id, "--avatar", str(img))
        self.assertEqual(code, 0, err)
        on_disk = read(work)["supporters"][0]
        self.assertIn("avatar", on_disk, "edit --avatar 后 avatar 键必须落盘（canonical 剥键回归）")
        self.assertTrue(str(on_disk["avatar"]).startswith(
            "https://raw.githubusercontent.com/ByteRax/zcode-token-usage-statusbar/supporters-data/assets/"))
        self.assertTrue((self.dir / "assets").exists(), "webp 头像应写入数据分支 assets/")

class SupportersDemoIsolationTests(unittest.TestCase):
    """demo 隔离：演示文档可作校验输入，但源码与分发面零出现。"""

    @staticmethod
    def demo_names_and_ids():
        """动态提取演示名单的人名与 ID，测试源码不硬编码这些内容。"""
        if DEMO.is_file():
            doc = json.loads(DEMO.read_text(encoding="utf-8"))
        else:
            doc = read(FIXTURES / "valid-nine.json")  # 与演示文档字节相同的仓库内向量
        names = sorted({row["name"] for row in doc["supporters"] if row["name"]})
        ids = sorted({row["id"] for row in doc["supporters"]})
        return names, ids

    @unittest.skipUnless(DEMO.is_file(), "工作包演示名单不在本机时跳过")
    def test_demo_document_validates_as_input(self):
        code, out, err = run_cli("validate", str(DEMO))
        self.assertEqual(code, 0, err)
        self.assertEqual(out, "VALID: 9 public entries\n")

    def test_no_demo_file_in_repo(self):
        self.assertEqual(list(ROOT.rglob("supporters.demo.json")), [])

    def test_runtime_surfaces_contain_no_demo_content(self):
        names, ids = self.demo_names_and_ids()
        self.assertTrue(names and ids, "演示内容提取失败，断言会空转")
        needles = names + ids
        roots = [ROOT / d for d in DIST_SCAN_DIRS]
        roots.append(ROOT / "overlay.js")
        scanned = 0
        for root in roots:
            paths = [root] if root.is_file() else root.rglob("*") if root.is_dir() else []
            for path in paths:
                if not path.is_file() or path.suffix not in DIST_SCAN_SUFFIX:
                    continue
                if path.stat().st_size > 4 * 1024 * 1024:
                    continue
                text = path.read_text(encoding="utf-8", errors="ignore")
                for needle in needles:
                    with self.subTest(file=str(path.relative_to(ROOT)), needle=needle[:8]):
                        self.assertNotIn(needle, text)
                scanned += 1
        self.assertGreater(scanned, 100, "分发面扫描面过窄，断言可能空转")


if __name__ == "__main__":
    unittest.main()