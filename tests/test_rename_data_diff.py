# -*- coding: utf-8 -*-
"""A03 差分脚本回归锁（prepare/data.md D2）。

验证 tests/helpers/rename_data_diff.py：
  1. 同一树 × 同一样本 → 零差异（脚本自检，退出码 0）；
  2. 故意改坏的样本（第二套目录、丢未知键、权限变宽、少一条统计）→ 必须报对应差异，
     含 quota-secrets.json 权限位（阳性对照，防「永远绿灯」的差分器）；
  3. v1.5.44 → BASE 全链差分：四卡／配置／密钥零差异，zusage3.* 键清单只增不删。

全部在隔离临时目录铺合成样本（rename_data_fixture），不触碰真实 ~/.zcode，不出网。
"""
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

from tests.helpers import rename_data_diff as driver    # noqa: E402
from tests.helpers import rename_data_fixture as fixture  # noqa: E402


def has_tag(tag):
    try:
        r = subprocess.run(["git", "-C", str(REPO), "rev-parse", "-q", "--verify", tag],
                           capture_output=True, timeout=30)
        return r.returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def corrupt_sample(src, dest):
    """四类故意坏点：第二套目录、丢未知键、权限变宽、少一条统计。"""
    shutil.copytree(src, dest)
    home = dest / "home"
    second_cfg = home / ".zcode" / "zcode-token-usage-statusbar" / "config.json"
    cfg = json.loads(second_cfg.read_text(encoding="utf-8"))
    newdb = home / ".raxbox-next" / "cli" / "db" / "db.sqlite"      # 坏点1：第二套 RaxBox 目录
    newdb.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(home / ".zcode" / "cli" / "db" / "db.sqlite", newdb)
    cfg.setdefault("hosts", {}).setdefault("zcode", {})["db_path"] = str(newdb)
    second_cfg.write_text(json.dumps(cfg, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    rt = dest / "runtime" / "config.json"                            # 坏点2：丢未知键
    rc = json.loads(rt.read_text(encoding="utf-8"))
    rc.pop("raxboxFuture")
    rt.write_text(json.dumps(rc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    os.chmod(dest / "runtime" / "quota-secrets.json", 0o644)         # 坏点3：权限变宽
    con = sqlite3.connect(str(newdb))                                # 坏点4：少一条统计
    con.execute("delete from model_usage where id='mu-r2'")
    con.commit()
    con.close()
    return dest


class RenameDataDiffTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = tempfile.TemporaryDirectory(prefix="a03-difftest-")
        root = Path(cls._tmp.name)
        cls.sample = fixture.build_sample(root / "sample")
        cls.broken = corrupt_sample(cls.sample, root / "sample-broken")
        cls.out_dir = root / "out"
        cls.out_dir.mkdir()

    @classmethod
    def tearDownClass(cls):
        cls._tmp.cleanup()

    def run_diff(self, name, old=REPO, new=REPO, sample=None, sample_new=None):
        out = self.out_dir / f"{name}.json"
        code = driver.run(old, new, sample or self.sample, str(out), sample_new=sample_new)
        return code, json.loads(out.read_text(encoding="utf-8"))

    def test_same_tree_same_sample_is_zero_diff(self):
        code, report = self.run_diff("zero")
        self.assertEqual(code, 0)
        self.assertTrue(report["equal"], json.dumps(report["diff"], ensure_ascii=False)[:800])
        self.assertEqual(report["counts"]["diff_entries"], 0)
        # 投影非退化自检：样本计数必须真实到达 CLI（防全零假通过）
        today = report["sides"]["new"]["projection"]["today"]
        self.assertEqual(today["requests"], 4)
        self.assertEqual(today["input"], 12345 + 8000 + 900 + 5000)
        ap = report["sides"]["new"]["projection"]["all_projects_totals"]
        self.assertEqual(ap["input"], 53245)
        # 假密钥内容与权限位被如实报告（POSIX 0600；Windows 没有 POSIX 权限位，stat 恒报 0666）
        self.assertEqual(report["sides"]["new"]["quota_secrets"],
                         {"sha256": driver.sha256_file(self.sample / "runtime" / "quota-secrets.json"),
                          "mode": "0o666" if os.name == "nt" else "0o600"})

    def test_corrupted_sample_reports_every_fault(self):
        code, report = self.run_diff("broken", sample_new=self.broken)
        self.assertEqual(code, 1)
        self.assertFalse(report["equal"])
        groups = report["diff"]
        # 坏点3：权限位差异被点名（Windows 上 chmod 是空操作，这个坏点构造不出来：只能断言工具不谎报）
        if os.name == "nt":
            self.assertFalse([d for d in groups.get("quota_secrets", []) if d.get("leaf") == "mode"])
        else:
            self.assertIn({"path": "$.quota_secrets.mode", "leaf": "mode", "old": '"0o600"', "new": '"0o644"'},
                          groups["quota_secrets"])
        # 坏点2：运行配置字节与生效配置都变（raxboxFuture 被丢）
        self.assertIn("runtime_config_sha256", groups)
        self.assertIn("effective_config", groups)
        # 坏点1：第二套目录 → 解析路径差异
        self.assertIn("paths", groups)
        # 坏点4：少一条统计 → 四卡投影差异（今日 4→3 条、input 少 8000）
        self.assertIn("projection", groups)
        today = report["sides"]["new"]["projection"]["today"]
        self.assertEqual(today["requests"], 3)
        self.assertEqual(today["input"], 12345 + 900 + 5000)

    def test_v1544_to_base_keeps_all_cards_and_only_adds_zusage3_keys(self):
        if not has_tag("v1.5.44"):
            self.skipTest("仓库没有 v1.5.44 tag")
        old_tree = Path(self._tmp.name) / "v1544"
        old_tree.mkdir()
        archive = subprocess.run(["git", "-C", str(REPO), "archive", "v1.5.44"], capture_output=True, timeout=120)
        subprocess.run(["tar", "-x", "-C", str(old_tree)], input=archive.stdout, capture_output=True, timeout=120)
        code, report = self.run_diff("v1544", old=old_tree)
        # 四卡／Token 拆分／模型统计／解析路径／配置／假密钥：全部零差异
        self.assertNotIn("projection", report["diff"], json.dumps(report["diff"].get("projection"), ensure_ascii=False)[:800])
        for silent in ("paths", "effective_config", "quota_secrets", "runtime_config_sha256", "theme_digest"):
            self.assertNotIn(silent, report["diff"])
        # 唯一允许的差异：zusage3.* 键清单只增不删（心跳键前缀不参与）
        inv = report["diff"].get("zusage3_inventory", [])
        removed = [e for e in inv if e["old"] not in ("null", None) and e["new"] in ("null", None)]
        self.assertEqual(removed, [], "v1.5.44 认识的 zusage3 键不允许在 BASE 消失")
        old_keys = set(report["sides"]["old"]["zusage3_inventory"])
        new_keys = set(report["sides"]["new"]["zusage3_inventory"])
        self.assertTrue(old_keys <= new_keys, f"消失键: {sorted(old_keys - new_keys)}")
        self.assertEqual(code, 1)   # 只因清单新增而报差异，属预期（逐项解释见 a03-report.md）


if __name__ == "__main__":
    unittest.main()
