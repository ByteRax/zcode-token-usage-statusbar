# -*- coding: utf-8 -*-
"""主进程业务域的代际协议（runtime_lock.py 尾段）：部署方与主进程监督核之间的共享契约。

部署方（deploy_hot.py / overlay_install.py）写完一组域文件后，最后原子发布
<运行目录>/.main-gen/ready/<组>.json；监督核核对清单摘要与规范路径字节后才换代、提交后才销重启标记。
这里钉的是发布侧：清单形状、原子落盘、epoch 单调、非法输入一律拒绝且不在运行目录留协议目录。"""
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("main_gen_protocol_runtime_lock", ROOT / "runtime_lock.py")
rl = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(rl)

NEW_BOOTSTRAP = (
    "const LOADER_TRACKED = [\"inject-main.cjs\", \"domain-git.cjs\"];\n"
    "const MAIN_DOMAINS = [\n"
    "  { id: \"git\", files: [\"domain-git.cjs\"], services: [\"LOG\", \"fs\"], deps: { execFile, isLocalHostPage } },\n"
    "  { id: \"market-settings\", files: [\"domain-market-settings.cjs\"], deps: { randomBytes, pluginRelease: () => require(\"./plugin-release.cjs\") } },\n"
    "  { id: \"empty\", files: [\"sub/not-allowed.js\", \"../escape.cjs\"], deps: {} },\n"
    "];\n"
)
OLD_BOOTSTRAP = "const loadedHashes = { _loadedAt: Date.now(), _tracked: [\"inject-main.cjs\"] };\n"


def sha256(data):
    return hashlib.sha256(data).hexdigest()


class DomainGroupsTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.runtime = Path(temporary.name)

    def write(self, name, text):
        (self.runtime / name).write_text(text, encoding="utf-8")

    def test_reads_the_groups_registered_by_the_runtime_bootstrap(self):
        self.write("inject-main.cjs", NEW_BOOTSTRAP)
        groups = rl.domain_groups(self.runtime)
        # 组名形态之外的条目名被丢弃；一个合法条目都不剩的组不算登记
        self.assertEqual(groups, {"git": ["domain-git.cjs"], "market-settings": ["domain-market-settings.cjs"]})

    def test_a_bootstrap_without_a_supervisor_reports_none(self):
        self.assertIsNone(rl.domain_groups(self.runtime), "没有引导层文件")
        self.write("inject-main.cjs", OLD_BOOTSTRAP)
        self.assertIsNone(rl.domain_groups(self.runtime), "H1 之前的引导层：域文件只是惰性文件")
        self.write("inject-main.cjs", "const MAIN_DOMAINS = [\n  { id: \"git\", files: [\"domain-git.cjs\"] },\n")
        self.assertIsNone(rl.domain_groups(self.runtime), "数组没有收尾：不猜")

    def test_parses_the_real_kernel(self):
        groups = rl.domain_groups(ROOT)
        self.assertEqual(sorted(groups), ["enhance", "git", "market-settings", "performance", "project-icons", "quota-detail", "release-notes", "resmon", "settings", "stats-pump", "supporters", "sysmon", "theme", "turn-text", "usage-detail"])
        # 引导层登记的每一份域文件都必须是仓库里的真文件、且走分发台账（漏登记的域在部署时就会缺件）
        for group, files in groups.items():
            with self.subTest(group=group):
                self.assertTrue(files)
                for name in files:
                    self.assertTrue((ROOT / name).is_file(), f"引导层登记的域文件 {name} 必须在仓库里")
                    self.assertRegex(name, r"^domain-[a-z0-9-]+\.cjs$")
        sys_path = [str(ROOT)]
        if sys_path not in sys.path:
            sys.path.insert(0, str(ROOT))
        import sync_plugin
        ledger = set(sync_plugin.FILES)
        for files in groups.values():
            for name in files:
                self.assertIn(name, ledger, f"域文件 {name} 不在分发台账里")


class PublishDomainReadyTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.runtime = Path(temporary.name)
        self.first = b'"use strict";\nmodule.exports = { id: "demo" };\n'
        self.second = b'"use strict";\nmodule.exports = { id: "demo-b" };\n'
        (self.runtime / "domain-demo.cjs").write_bytes(self.first)
        (self.runtime / "domain-demo-extra.cjs").write_bytes(self.second)

    def ready_dir(self):
        return self.runtime / ".main-gen" / "ready"

    def test_manifest_lists_the_bytes_on_disk_and_lands_atomically(self):
        manifest = rl.publish_domain_ready(self.runtime, "demo", ["domain-demo.cjs", "domain-demo-extra.cjs"],
                                           transaction_id="gen-20261207-120000-abcdef", epoch=7)
        self.assertEqual(manifest, {
            "schema": 1, "group": "demo", "transactionId": "gen-20261207-120000-abcdef", "epoch": 7, "source": "deploy",
            "files": [{"name": "domain-demo.cjs", "sha256": sha256(self.first)},
                      {"name": "domain-demo-extra.cjs", "sha256": sha256(self.second)}],
        })
        on_disk = self.ready_dir() / "demo.json"
        self.assertEqual(json.loads(on_disk.read_text(encoding="utf-8")), manifest)
        self.assertEqual(on_disk.read_bytes()[-1:], b"\n", "文本文件以换行收尾")
        self.assertEqual(sorted(p.name for p in self.ready_dir().iterdir()), ["demo.json"], "不留临时文件")
        # 再发布一次：同一目标名原子替换，旧清单不残留成别的文件
        later = rl.publish_domain_ready(self.runtime, "demo", ["domain-demo.cjs"], epoch=8)
        self.assertEqual(json.loads(on_disk.read_text(encoding="utf-8")), later)
        self.assertEqual(sorted(p.name for p in self.ready_dir().iterdir()), ["demo.json"])

    def test_epoch_is_now_by_default_and_never_moves_backwards(self):
        before = int(time.time() * 1000)
        manifest = rl.publish_domain_ready(self.runtime, "demo", ["domain-demo.cjs"])
        after = int(time.time() * 1000)
        self.assertGreaterEqual(manifest["epoch"], before)
        self.assertLessEqual(manifest["epoch"], after)
        self.assertEqual(manifest["source"], "deploy")
        self.assertRegex(manifest["transactionId"], r"^gen-\d{8}-\d{6}-[0-9a-f]{6}$")
        # 运行中的监督核已经生效到更大的 epoch（时钟回拨或别的机器写的）：取「证据 + 1」，过期清单发不出去
        future = int(time.time() * 1000) + 3600 * 1000
        evidence_dir = self.runtime / ".main-gen"
        evidence_dir.mkdir(exist_ok=True)
        (evidence_dir / "evidence.json").write_text(json.dumps({"groups": {"demo": {"epoch": future}}}), encoding="utf-8")
        bumped = rl.publish_domain_ready(self.runtime, "demo", ["domain-demo.cjs"])
        self.assertEqual(bumped["epoch"], future + 1)
        (evidence_dir / "evidence.json").write_text(json.dumps({"groups": {"demo": {"epoch": "7"}}}), encoding="utf-8")
        before = int(time.time() * 1000)
        fallback = rl.publish_domain_ready(self.runtime, "demo", ["domain-demo.cjs"])
        self.assertGreaterEqual(fallback["epoch"], before, "证据里的 epoch 不是正整数：不采信")
        self.assertLessEqual(fallback["epoch"], int(time.time() * 1000))

    def test_transaction_ids_are_unique_enough_for_repeated_publishes(self):
        ids = {rl.publish_domain_ready(self.runtime, "demo", ["domain-demo.cjs"])["transactionId"] for _ in range(20)}
        self.assertEqual(len(ids), 20)

    def test_invalid_input_is_refused_before_anything_is_written(self):
        cases = [
            (("Demo", ["domain-demo.cjs"]), ValueError),
            (("", ["domain-demo.cjs"]), ValueError),
            (("a/b", ["domain-demo.cjs"]), ValueError),
            (("a b", ["domain-demo.cjs"]), ValueError),
            (("demo", []), ValueError),
            (("demo", ["domain-demo.cjs", "domain-demo.cjs"]), ValueError),
            (("demo", ["not-a-domain.js"]), ValueError),
            (("demo", ["../domain-demo.cjs"]), ValueError),
            (("demo", ["sub/domain-demo.cjs"]), ValueError),
            (("demo", [".hidden.cjs"]), ValueError),
            (("demo", ["domain-missing.cjs"]), FileNotFoundError),
            (("demo", ["domain-dir.cjs"]), FileNotFoundError),
        ]
        (self.runtime / "domain-dir.cjs").mkdir()
        for args, error in cases:
            with self.subTest(args=args):
                with self.assertRaises(error):
                    rl.publish_domain_ready(self.runtime, *args)
        for kwargs in ({"source": "deploy "}, {"source": "Deploy"}, {"source": "other"}, {"transaction_id": "bad id"},
                       {"transaction_id": "x" * 65}, {"transaction_id": ""}, {"epoch": 0}, {"epoch": -3}, {"epoch": True},
                       {"epoch": "9"}, {"epoch": 1.5}):
            with self.subTest(kwargs=kwargs):
                with self.assertRaises(ValueError):
                    rl.publish_domain_ready(self.runtime, "demo", ["domain-demo.cjs"], **kwargs)
        self.assertFalse((self.runtime / ".main-gen").exists(), "被拒的发布不在运行目录里建协议目录")

    def test_a_symlink_or_a_non_file_target_is_refused(self):
        link = self.runtime / "domain-link.cjs"
        try:
            link.symlink_to(self.runtime / "domain-demo.cjs")
        except (OSError, NotImplementedError, AttributeError):
            self.skipTest("本平台建不了符号链接")
        self.addCleanup(lambda: link.unlink())
        with self.assertRaises(FileNotFoundError):
            rl.publish_domain_ready(self.runtime, "demo", ["domain-link.cjs"])
        self.assertFalse((self.runtime / ".main-gen").exists())

    def test_sources_cover_rollback_and_dev_publishes(self):
        for source in ("rollback", "dev"):
            with self.subTest(source=source):
                self.assertEqual(rl.publish_domain_ready(self.runtime, "demo", ["domain-demo.cjs"], source=source)["source"], source)

    def test_protocol_names_match_the_supervisor_patterns(self):
        # 发布侧与监督核（main-supervisor.cjs 的 GROUP_ID_RE / FILE_NAME_RE / TX_RE）必须认同一套名字形态
        supervisor = (ROOT / "main-supervisor.cjs").read_text(encoding="utf-8")
        for const, ours in (("GROUP_ID_RE", rl.GEN_GROUP_RE), ("FILE_NAME_RE", rl.GEN_FILE_RE), ("TX_RE", rl.GEN_TX_RE)):
            with self.subTest(const=const):
                found = re.search(r"const " + const + r" = /\^(.+)\$/;", supervisor)
                self.assertIsNotNone(found, "监督核里的名字形态常量改名了：发布侧要跟着对齐")
                self.assertEqual(found.group(1), ours.pattern)


class ReadGenEvidenceTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.runtime = Path(temporary.name)

    def write(self, text):
        target = self.runtime / ".main-gen" / "evidence.json"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
        return target

    def test_missing_or_unreadable_evidence_is_none(self):
        self.assertIsNone(rl.read_gen_evidence(self.runtime))
        self.assertIsNone(rl.read_gen_evidence(self.runtime / "nowhere"))
        self.write("{ not json")
        self.assertIsNone(rl.read_gen_evidence(self.runtime))
        self.write("[1, 2]")
        self.assertIsNone(rl.read_gen_evidence(self.runtime), "不是对象：不采信")
        self.write("null")
        self.assertIsNone(rl.read_gen_evidence(self.runtime))

    def test_evidence_object_is_returned_as_is(self):
        data = {"schema": 1, "identity": {"pid": 4242}, "groups": {"git": {"epoch": 3, "state": "ACTIVE"}}}
        self.write(json.dumps(data))
        self.assertEqual(rl.read_gen_evidence(self.runtime), data)
        self.assertEqual(rl._gen_epoch(rl.read_gen_evidence(self.runtime), "git"), 3)
        self.assertIsNone(rl._gen_epoch(rl.read_gen_evidence(self.runtime), "nope"))
        self.assertIsNone(rl._gen_epoch(None, "git"))
        self.write(json.dumps({"groups": {"git": {"epoch": True}, "other": {"epoch": 0}, "third": {"epoch": "5"}}}))
        evidence = rl.read_gen_evidence(self.runtime)
        for group in ("git", "other", "third"):
            self.assertIsNone(rl._gen_epoch(evidence, group), group)


if __name__ == "__main__":
    unittest.main()
