# -*- coding: utf-8 -*-
from contextlib import ExitStack
import json
import os
import stat
from unittest import mock
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import runtime_lock


class EnhanceProviderTransactionTests(unittest.TestCase):
    """直接调用覆盖（issue #442 起 Windows 平台门移除，两平台同跑）：uid/0600 语义
    POSIX 专属、Windows 随 profile 目录 ACL（quota-secrets.json 同款取舍）。"""

    def test_save_revision_key_actions_and_conflict(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            first = runtime_lock.update_enhance_provider(runtime, 0, {
                "mode": "custom", "source": "manual", "baseUrl": "https://example.test/v1",
                "protocol": "openai-chat-completions", "model": "model-a",
                "keyAction": "replace", "apiKey": "secret-fixture"})
            self.assertEqual(first["revision"], 1)
            second = runtime_lock.update_enhance_provider(runtime, 1, {"model": "model-b", "keyAction": "keep"})
            self.assertEqual(second["apiKey"], "secret-fixture")
            with self.assertRaises(ValueError):
                runtime_lock.update_enhance_provider(runtime, 1, {"model": "stale", "keyAction": "keep"})
            self.assertEqual(json.loads((runtime / "enhance-provider.json").read_text())["model"], "model-b")
            third = runtime_lock.update_enhance_provider(runtime, 2, {"keyAction": "clear"})
            self.assertNotIn("apiKey", third)
            if os.name != "nt":
                self.assertEqual(stat.S_IMODE((runtime / "enhance-provider.json").stat().st_mode), 0o600)

    def test_changing_protocol_does_not_reuse_saved_key(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            runtime_lock.update_enhance_provider(runtime, 0, {
                "mode": "custom", "source": "manual", "baseUrl": "https://example.test/v1",
                "protocol": "openai-chat-completions", "keyAction": "replace", "apiKey": "secret-fixture"})
            updated = runtime_lock.update_enhance_provider(runtime, 1, {
                "protocol": "openai-responses", "keyAction": "keep"})
            self.assertNotIn("apiKey", updated)

    def test_save_history_boolean_persisted_and_type_checked(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            updated = runtime_lock.update_enhance_provider(runtime, 0, {"saveHistory": True})
            self.assertIs(updated["saveHistory"], True)
            with self.assertRaises(ValueError):
                runtime_lock.update_enhance_provider(runtime, 1, {"saveHistory": "on"})

    def test_allow_downgrade_boolean_persisted_and_type_checked(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            updated = runtime_lock.update_enhance_provider(runtime, 0, {"allowDowngrade": False})
            self.assertIs(updated["allowDowngrade"], False)
            with self.assertRaises(ValueError):
                runtime_lock.update_enhance_provider(runtime, 1, {"allowDowngrade": "yes"})

    def test_corrupt_or_symlink_configuration_is_preserved(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            config = runtime / "enhance-provider.json"
            config.write_text("{broken", encoding="utf-8")
            with self.assertRaises(ValueError):
                runtime_lock.update_enhance_provider(runtime, 0, {"keyAction": "keep"})
            self.assertEqual(config.read_text(), "{broken")
            if hasattr(os, "symlink") and os.name != "nt":
                config.unlink()
                target = runtime / "target"
                target.write_text("untouched")
                config.symlink_to(target)
                with self.assertRaises((OSError, ValueError)):
                    runtime_lock.update_enhance_provider(runtime, 0, {"keyAction": "keep"})
                self.assertEqual(target.read_text(), "untouched")


class EnhanceProviderCliExitCodeTests(unittest.TestCase):
    """CLI 退出码传播契约（两平台都跑，无平台跳过）：issue #442 后两平台都走
    revision 冲突路径（raise → ok:false JSON + 退出码 1 + 配置不动），断言相同。"""

    def test_cli_conflict_exits_nonzero(self):
        # 回归：main() 的 return 1 曾未传播为退出码，主进程把事务失败当成功（假 ok:true）
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            config = runtime / "enhance-provider.json"
            config.write_text(json.dumps({"version": 1, "revision": 0, "mode": "default"}), encoding="utf-8")
            if os.name != "nt":
                config.chmod(0o600)
            done = subprocess.run(
                [sys.executable, str(ROOT / "runtime_lock.py"), "--update-enhance-provider", str(runtime)],
                input=json.dumps({"revision": 999999, "changes": {"keyAction": "keep"}}),
                capture_output=True, text=True, encoding="utf-8", timeout=15)
            self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
            self.assertFalse(json.loads(done.stdout)["ok"])
            self.assertEqual(json.loads(config.read_text())["revision"], 0)


class ConfigTransactionTests(unittest.TestCase):
    @unittest.skipIf(os.name == "nt", "POSIX permissions")
    def test_existing_config_mode_and_owner_survive_atomic_merge(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            config = runtime / "config.json"
            config.write_text('{"plugin_auto_update":false}')
            config.chmod(0o644)
            before = config.stat()
            runtime_lock.update_config(runtime, {"answer_rate_line": False})
            after = config.stat()
            self.assertEqual(stat.S_IMODE(after.st_mode), 0o644)
            self.assertEqual((after.st_uid, after.st_gid), (before.st_uid, before.st_gid))

    def test_installer_returns_config_and_lock_to_user_on_every_update(self):
        import install
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            with mock.patch.object(install, "chown_to_user") as chown:
                install.update_runtime_config(runtime, {"asar_path": "fixture.asar"})
            self.assertEqual(chown.call_args_list,
                             [mock.call(runtime), mock.call(runtime / "config.json"),
                              mock.call(runtime / "plugin-config.lock")])
            config = json.loads((runtime / "config.json").read_text())
            self.assertEqual(config, {"asar_path": "fixture.asar"})

    def test_changes_and_defaults_preserve_explicit_opt_out(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            config = runtime / "config.json"
            config.write_text('{"plugin_auto_update": false, "python_path": "custom"}', encoding="utf-8")
            runtime_lock.update_config(runtime, {"asar_path": "fixture.asar"},
                                       {"python_path": "fallback", "plugin_auto_update": True})
            self.assertEqual(json.loads(config.read_text()), {
                "plugin_auto_update": False, "python_path": "custom", "asar_path": "fixture.asar"})

    def test_merge_preserves_unknown_keys_and_replaces_only_direct_children(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            config = runtime / "config.json"
            config.write_text(json.dumps({
                "unknown": {"enabled": False},
                "mobile_relay": {"enabled": False, "keep": {"nested": 1},
                                 "transport": {"old": True}},
                "literal.enabled": {"keep": True},
            }), encoding="utf-8")
            merge = {"mobile_relay": {"enabled": True, "transport": {"new": True}},
                     "literal.enabled": {"value": False}}
            before = json.dumps(merge)
            self.assertTrue(runtime_lock.update_config(runtime, {}, merge=merge))
            self.assertEqual(json.loads(config.read_text()), {
                "unknown": {"enabled": False},
                "mobile_relay": {"enabled": True, "keep": {"nested": 1},
                                 "transport": {"new": True}},
                "literal.enabled": {"keep": True, "value": False},
            })
            self.assertEqual(json.dumps(merge), before)
            with mock.patch.object(runtime_lock, "_write_marker") as write:
                self.assertFalse(runtime_lock.update_config(runtime, {}, merge=merge))
            write.assert_not_called()

    def test_merge_persists_boolean_values_even_when_legacy_numbers_compare_equal(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            config = runtime / "config.json"
            for old, new in ((0, False), (1, True), (0.0, False), (1.0, True),
                             ({"enabled": 1}, {"enabled": True})):
                with self.subTest(old=old, new=new):
                    config.write_text(json.dumps({"mobile_relay": {"enabled": old, "keep": 1}}),
                                      encoding="utf-8")
                    merge = {"mobile_relay": {"enabled": new}}
                    self.assertTrue(runtime_lock.update_config(runtime, {}, merge=merge))
                    value = json.loads(config.read_text())["mobile_relay"]["enabled"]
                    self.assertEqual(json.dumps(value), json.dumps(new))
                    self.assertFalse(runtime_lock.update_config(runtime, {}, merge=merge))
            # The old top-level-only API keeps its existing equality/no-op behavior.
            config.write_text('{"legacy": 0}', encoding="utf-8")
            self.assertFalse(runtime_lock.update_config(runtime, {"legacy": False}))
            self.assertEqual(config.read_text(), '{"legacy": 0}')

    def test_merge_uses_empty_object_for_missing_or_nonobject_old_field(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            config = runtime / "config.json"
            for current in ({}, *({"mobile_relay": value}
                                 for value in (None, False, True, 0, "legacy", [], [1]))):
                with self.subTest(current=current):
                    config.write_text(json.dumps(dict(current, unknown=False)), encoding="utf-8")
                    self.assertTrue(runtime_lock.update_config(
                        runtime, {}, merge={"mobile_relay": {"enabled": False}}))
                    self.assertEqual(json.loads(config.read_text()), {
                        "unknown": False, "mobile_relay": {"enabled": False}})
            config.unlink()
            self.assertTrue(runtime_lock.update_config(
                runtime, {}, merge={"mobile_relay": {"enabled": True}}))
            self.assertEqual(json.loads(config.read_text()), {"mobile_relay": {"enabled": True}})

    def test_merge_follows_existing_top_level_changes_and_defaults(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            config = runtime / "config.json"
            config.write_text(json.dumps({
                "plugin_auto_update": False, "python_path": "custom", "unknown": 1,
                "mobile_relay": {"old": True},
            }), encoding="utf-8")
            changes = {"mobile_relay": {"replacement": True}, "python_path": "changed"}
            defaults = {"mobile_relay": {"default": True}, "plugin_auto_update": True,
                        "new_group": {"keep": True}}
            self.assertTrue(runtime_lock.update_config(runtime, changes, defaults, {
                "mobile_relay": {"enabled": True}, "new_group": {"enabled": False}}))
            self.assertEqual(json.loads(config.read_text()), {
                "plugin_auto_update": False, "python_path": "changed", "unknown": 1,
                "mobile_relay": {"replacement": True, "enabled": True},
                "new_group": {"keep": True, "enabled": False},
            })
            # No merge argument: an object-valued changes entry still replaces the whole field.
            self.assertTrue(runtime_lock.update_config(runtime, {"mobile_relay": {"enabled": False}}))
            self.assertEqual(json.loads(config.read_text())["mobile_relay"], {"enabled": False})
            self.assertFalse(runtime_lock.update_config(runtime, {}, defaults, None))

    def test_invalid_update_types_fail_without_writing_config(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            config = runtime / "config.json"
            before = '{"unknown": true, "mobile_relay": {"keep": 1}}'
            config.write_text(before, encoding="utf-8")
            invalid = []
            for value in (None, [], False, 1, "bad"):
                invalid.append((value, None, None))
                if value is not None:
                    invalid.extend([({}, value, None), ({}, None, value)])
                invalid.append(({}, None, {"mobile_relay": value}))
            invalid.extend([({}, None, {1: {}}), ({}, None, {"mobile_relay": {1: True}})])
            for key in ("__proto__", "constructor", "prototype"):
                invalid.extend([({}, None, {key: {"enabled": True}}),
                                ({}, None, {"mobile_relay": {key: True}})])
            for changes, defaults, merge in invalid:
                with self.subTest(changes=changes, defaults=defaults, merge=merge):
                    with self.assertRaises(ValueError):
                        runtime_lock.update_config(runtime, changes, defaults, merge)
                    self.assertEqual(config.read_text(), before)

    def test_corrupt_or_nonobject_config_is_preserved(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            config = runtime / "config.json"
            for value in ("{broken", "[]", "null", "true"):
                for merge in (None, {"mobile_relay": {"enabled": True}}):
                    with self.subTest(config=value, merge=merge):
                        config.write_text(value, encoding="utf-8")
                        with self.assertRaises(ValueError):
                            runtime_lock.update_config(runtime, {"plugin_auto_update": True}, merge=merge)
                        self.assertEqual(config.read_text(), value)

    def test_cli_merge_writers_read_latest_nested_config_inside_lock(self):
        with tempfile.TemporaryDirectory() as directory, ExitStack() as children:
            runtime = Path(directory)
            config = runtime / "config.json"
            config.write_text('{"mobile_relay": {"enabled": false, "keep": "stale"}}', encoding="utf-8")
            writers = []
            with runtime_lock.file_lock(runtime / "plugin-config.lock"):
                for merge in ({"mobile_relay": {"enabled": True}},
                              {"mobile_relay": {"other_writer": True}}):
                    # Signal immediately before attempting the lock; no timing sleeps or stale snapshots.
                    code = ("import sys; sys.path.insert(0, sys.argv[1]); import runtime_lock; "
                            "original = runtime_lock.file_lock; "
                            "runtime_lock.file_lock = lambda path: "
                            "(print('waiting', flush=True), original(path))[1]; "
                            "sys.argv = [sys.argv[0], '--update-config', sys.argv[2]]; runtime_lock.main()")
                    child = children.enter_context(subprocess.Popen(
                        [sys.executable, "-B", "-c", code, str(ROOT), str(runtime)], stdin=subprocess.PIPE,
                        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8"))
                    children.callback(lambda child=child: child.kill() if child.poll() is None else None)
                    child.stdin.write(json.dumps({"changes": {}, "merge": merge}))
                    child.stdin.close()
                    child.stdin = None
                    self.assertEqual(child.stdout.readline().strip(), "waiting")
                    writers.append(child)
                config.write_text(json.dumps({
                    "unknown": {"fresh": True}, "plugin_auto_update": False,
                    "mobile_relay": {"enabled": False, "keep": "latest", "nested": {"latest": 1}},
                }), encoding="utf-8")
            for child in writers:
                out, err = child.communicate(timeout=15)
                self.assertEqual(child.returncode, 0, err)
                row = json.loads(out)
                self.assertEqual((row["ok"], row["changed"]), (True, True))
                self.assertRegex(row["revision"], r"^[0-9a-f]{16}$", "回执带配置修订号")
            self.assertEqual(json.loads(config.read_text()), {
                "unknown": {"fresh": True}, "plugin_auto_update": False,
                "mobile_relay": {"enabled": True, "keep": "latest", "nested": {"latest": 1},
                                 "other_writer": True},
            })

    def test_cli_writers_wait_for_lock_and_merge_latest_config(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            config = runtime / "config.json"
            config.write_text('{"plugin_auto_update": true}', encoding="utf-8")
            children = []
            with runtime_lock.file_lock(runtime / "plugin-config.lock"):
                for changes in ({"asar_path": "fixture.asar"}, {"answer_rate_line": False}):
                    child = subprocess.Popen([sys.executable, str(ROOT / "runtime_lock.py"),
                                              "--update-config", str(runtime)], stdin=subprocess.PIPE,
                                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8")
                    child.stdin.write(json.dumps({"changes": changes}))
                    child.stdin.close()
                    child.stdin = None
                    children.append(child)
                config.write_text('{"plugin_auto_update": false, "remote": {"enabled": true}}', encoding="utf-8")
            for child in children:
                out, err = child.communicate(timeout=15)
                self.assertEqual(child.returncode, 0, err)
                self.assertTrue(json.loads(out)["ok"])
            self.assertEqual(json.loads(config.read_text()), {
                "plugin_auto_update": False, "remote": {"enabled": True},
                "asar_path": "fixture.asar", "answer_rate_line": False})


class ConfigRevisionTests(unittest.TestCase):
    """全面热更新 3.0：配置修订号与乐观并发（多窗／多写方不互相盖掉对方的改动）。"""

    def _runtime(self):
        runtime = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (runtime / "config.json").write_text(json.dumps({"auto_reset_card": {"enabled": True, "min_used_percent": 80}}), encoding="utf-8")
        return runtime

    def test_revision_tracks_content_and_is_stable_for_unchanged_config(self):
        runtime = self._runtime()
        first = runtime_lock.update_config_checked(runtime, {"answer_rate_line": False})
        self.assertEqual((first["ok"], first["changed"]), (True, True))
        again = runtime_lock.update_config_checked(runtime, {"answer_rate_line": False})
        self.assertEqual((again["ok"], again["changed"], again["revision"]), (True, False, first["revision"]), "内容不变则修订号不变")
        third = runtime_lock.update_config_checked(runtime, {}, None, {"auto_reset_card": {"min_used_percent": 90}})
        self.assertEqual((third["changed"], third["revision"] == first["revision"]), (True, False))
        self.assertEqual(third["revision"], runtime_lock.config_revision(json.loads((runtime / "config.json").read_text(encoding="utf-8"))))
        self.assertEqual(runtime_lock.update_config(runtime, {"answer_rate_line": True}), True, "旧入口的布尔返回不变")

    def test_expect_refuses_to_overwrite_a_value_another_writer_changed_in_the_meantime(self):
        runtime = self._runtime()
        # 调用方读到的是 min_used_percent=80，据此算好整键替换；期间别的窗口把 cooldown 写进去了
        stale_expect = {"auto_reset_card": {"enabled": True, "min_used_percent": 80}}
        runtime_lock.update_config(runtime, {}, None, {"auto_reset_card": {"cooldown_min": 5}})
        result = runtime_lock.update_config_checked(runtime, {"auto_reset_card": {"enabled": True, "min_used_percent": 95}}, None, None, stale_expect)
        self.assertEqual((result["ok"], result["error"], result["keys"]), (False, "revision_conflict", ["auto_reset_card"]))
        self.assertEqual(result["changed"], False)
        self.assertEqual(json.loads((runtime / "config.json").read_text(encoding="utf-8"))["auto_reset_card"],
                         {"enabled": True, "min_used_percent": 80, "cooldown_min": 5}, "冲突时不写：别人的改动原样保留")
        # 调用方按最新配置重算后再提交：通过
        latest = json.loads((runtime / "config.json").read_text(encoding="utf-8"))["auto_reset_card"]
        merged = dict(latest, min_used_percent=95)
        ok = runtime_lock.update_config_checked(runtime, {"auto_reset_card": merged}, None, None, {"auto_reset_card": latest})
        self.assertEqual((ok["ok"], ok["changed"]), (True, True))
        self.assertEqual(json.loads((runtime / "config.json").read_text(encoding="utf-8"))["auto_reset_card"], merged)

    def test_expect_on_untouched_keys_does_not_block_and_bad_expect_is_rejected(self):
        runtime = self._runtime()
        ok = runtime_lock.update_config_checked(runtime, {"answer_rate_line": False}, None, None,
                                                {"auto_reset_card": {"enabled": True, "min_used_percent": 80}})
        self.assertEqual(ok["ok"], True, "期望值只约束它点名的那几个键")
        with self.assertRaises(ValueError):
            runtime_lock.update_config_checked(runtime, {"answer_rate_line": False}, None, None, {"constructor": {}})
        with self.assertRaises(ValueError):
            runtime_lock.update_config_checked(runtime, {"answer_rate_line": False}, None, None, ["nope"])

    def test_cli_reports_conflict_with_nonzero_exit_and_current_revision(self):
        runtime = self._runtime()
        runtime_lock.update_config(runtime, {"answer_rate_line": False})
        proc = subprocess.run([sys.executable, "-B", str(ROOT / "runtime_lock.py"), "--update-config", str(runtime)],
                              input=json.dumps({"changes": {"answer_rate_line": True}, "expect": {"answer_rate_line": True}}),
                              capture_output=True, text=True, encoding="utf-8", timeout=30)
        self.assertEqual(proc.returncode, 1)
        row = json.loads(proc.stdout)
        self.assertEqual((row["ok"], row["error"], row["keys"]), (False, "revision_conflict", ["answer_rate_line"]))
        self.assertEqual(json.loads((runtime / "config.json").read_text(encoding="utf-8"))["answer_rate_line"], False)
        proc = subprocess.run([sys.executable, "-B", str(ROOT / "runtime_lock.py"), "--update-config", str(runtime)],
                              input=json.dumps({"changes": {"answer_rate_line": True}}),
                              capture_output=True, text=True, encoding="utf-8", timeout=30)
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(json.loads(proc.stdout)["changed"], True)


class ConfigExpectAbsenceTests(unittest.TestCase):
    """expect 里「键不在」的表示是 None（JSON null）——与盘上 current.get(key) 的 None 相等；{} 与「不在」不相等。
    调用方要把读到的原值如实带过来（每日巡检 2026-12-25 WDA-477：domain-settings.cjs 曾把归一化后的 {} 当期望值，
    配置里还没有 auto_reset_card 的用户第一次保存就永远 revision_conflict）。"""

    def test_an_absent_key_with_a_null_expectation_is_not_a_conflict_and_the_write_creates_the_key(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            (runtime / "config.json").write_text(json.dumps({"other": 1}), encoding="utf-8")
            result = runtime_lock.update_config_checked(runtime, {"auto_reset_card": {"enabled": True}}, None, None, {"auto_reset_card": None})
            self.assertEqual((result["ok"], result["changed"]), (True, True))
            on_disk = json.loads((runtime / "config.json").read_text(encoding="utf-8"))
            self.assertEqual((on_disk["auto_reset_card"], on_disk["other"]), ({"enabled": True}, 1))

    def test_a_null_expectation_still_conflicts_when_the_key_appeared_since_the_read(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            (runtime / "config.json").write_text(json.dumps({}), encoding="utf-8")
            runtime_lock.update_config(runtime, {}, None, {"auto_reset_card": {"cooldown_min": 5}})   # 读到「不在」之后别的窗口建了键
            result = runtime_lock.update_config_checked(runtime, {"auto_reset_card": {"enabled": True}}, None, None, {"auto_reset_card": None})
            self.assertEqual((result["ok"], result["error"], result["keys"]), (False, "revision_conflict", ["auto_reset_card"]))
            self.assertEqual(json.loads((runtime / "config.json").read_text(encoding="utf-8"))["auto_reset_card"], {"cooldown_min": 5},
                             "冲突时不写：别人的改动原样保留")


class ConfigWriteFastPathTests(unittest.TestCase):
    """全面热更新 3.0：`--update-config RUNTIME` 不经命令行解析器（Python 3.14 的 argparse 会带进 shutil → dataclasses、
    compression 等一串，占这个一次性进程启动时间的四分之一——用户点开关到界面生效的前台延迟里它就是瓶颈）；其它写法照旧走
    解析器；两种形式的回执与退出码一致。"""

    def test_the_two_argument_form_never_imports_the_argument_parser(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            (runtime / "config.json").write_text(json.dumps({"a": 1}), encoding="utf-8")
            code = ("import sys, json; sys.path.insert(0, sys.argv[1]); import runtime_lock; "
                    "sys.argv = [sys.argv[0], '--update-config', sys.argv[2]]; rc = runtime_lock.main(); "
                    "sys.stderr.write(json.dumps({'rc': rc, 'argparse': 'argparse' in sys.modules, 'shutil': 'shutil' in sys.modules})); "
                    "sys.exit(rc)")
            proc = subprocess.run([sys.executable, "-B", "-c", code, str(ROOT), str(runtime)],
                                  input=json.dumps({"changes": {"answer_rate_line": True}}), capture_output=True, text=True,
                                  encoding="utf-8", timeout=60)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual(json.loads(proc.stdout)["ok"], True)
            self.assertEqual(json.loads(proc.stderr), {"rc": 0, "argparse": False, "shutil": False},
                             "快路径不导入命令行解析器与它带进的那一串")
            self.assertIs(json.loads((runtime / "config.json").read_text(encoding="utf-8"))["answer_rate_line"], True)

    def test_the_equals_form_still_goes_through_the_parser_and_agrees(self):
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            (runtime / "config.json").write_text(json.dumps({"answer_rate_line": False}), encoding="utf-8")
            for argv in (["--update-config", str(runtime)], ["--update-config=" + str(runtime)]):
                proc = subprocess.run([sys.executable, "-B", str(ROOT / "runtime_lock.py"), *argv],
                                      input=json.dumps({"changes": {"answer_rate_line": True}}), capture_output=True, text=True,
                                      encoding="utf-8", timeout=60)
                self.assertEqual(proc.returncode, 0, proc.stderr)
                self.assertEqual(json.loads(proc.stdout)["ok"], True, argv)
                self.assertIs(json.loads((runtime / "config.json").read_text(encoding="utf-8"))["answer_rate_line"], True, argv)
            # 载荷形状不对：两条路径都按 ValueError 失败，不写盘
            for argv in (["--update-config", str(runtime)], ["--update-config=" + str(runtime)]):
                proc = subprocess.run([sys.executable, "-B", str(ROOT / "runtime_lock.py"), *argv],
                                      input=json.dumps({"nope": 1}), capture_output=True, text=True, encoding="utf-8", timeout=60)
                self.assertNotEqual(proc.returncode, 0, argv)
                self.assertIn("config update must contain changes", proc.stderr, argv)

    def test_failure_diagnostics_on_stderr_are_utf8_even_under_a_legacy_code_page(self):
        """出站 stderr 钉 UTF-8：区域代码页下（spawn 方不注入 PYTHONUTF8）traceback 里的中文源码行曾按 GBK 落 stderr，
        按 UTF-8 读 stderr 的调用方解不出来——主进程桥拿到乱码，严格解码的读者整段拿不到（每日巡检 2026-12-25
        WDA-478，中文 Windows 实测）。这里把子进程的管道钉成 cp1252（PYTHONIOENCODING，任何平台都生效，同
        tests/test_cli_stdio_utf8.py 的做法）：只关 UTF-8 模式不够，macOS／Linux 的区域编码本来就是 UTF-8。"""
        with tempfile.TemporaryDirectory() as directory:
            runtime = Path(directory)
            (runtime / "config.json").write_text(json.dumps({"answer_rate_line": False}), encoding="utf-8")
            env = {name: value for name, value in os.environ.items() if name != "PYTHONIOENCODING"}
            env["PYTHONUTF8"] = "0"
            env["PYTHONIOENCODING"] = "cp1252"   # 关 UTF-8 模式后 macOS／Linux 仍是 UTF-8：管道必须显式钉成代码页
            proc = subprocess.run([sys.executable, "-B", str(ROOT / "runtime_lock.py"), "--update-config", str(runtime)],
                                  input=json.dumps({"nope": 1}).encode("utf-8"), capture_output=True, timeout=60, env=env)
            self.assertNotEqual(proc.returncode, 0)
            text = proc.stderr.decode("utf-8")   # 严格解码：GBK 字节在这一行抛 UnicodeDecodeError
            self.assertIn("ValueError: config update must contain changes", text)
            self.assertIn("事务失败", text, "traceback 里的中文源码行原样可读，不是乱码也不是替换字符")


class BoundedTempPrimitivesTests(unittest.TestCase):
    """issue #360 深化：runtime_lock.bounded_mkstemp / bounded_tempdir 与 token_rate
    临时文件创建的单次快错、碰撞上限与清理容错。"""

    def test_bounded_mkstemp_fails_fast_on_permission_error_and_caps_collisions(self):
        # patch_install 等模块经 from runtime_lock import bounded_mkstemp 共用本实现，
        # 这里直接钉 runtime_lock 侧：PermissionError 第一次就原样抛出（Windows ACL
        # 快错），换名重试正是 issue #360 的挂起机制；只有 FileExistsError 才重试
        # 至多 16 次（断言字面量，防同义反复）。
        with tempfile.TemporaryDirectory() as directory:
            attempts = {"n": 0}

            def denied(path, flags, *args, **kwargs):
                attempts["n"] += 1
                raise PermissionError(5, "denied", str(path))

            with mock.patch.object(runtime_lock.os, "open", side_effect=denied):
                with self.assertRaises(PermissionError):
                    runtime_lock.bounded_mkstemp(prefix="zusage-m-", dir=directory)
            self.assertEqual(attempts["n"], 1)

            collisions = {"n": 0}

            def occupied(path, flags, *args, **kwargs):
                collisions["n"] += 1
                raise FileExistsError(17, "exists", str(path))

            with mock.patch.object(runtime_lock.os, "open", side_effect=occupied):
                with self.assertRaises(FileExistsError):
                    runtime_lock.bounded_mkstemp(prefix="zusage-m-", dir=directory)
            self.assertEqual(collisions["n"], 16)

    def test_bounded_tempdir_fails_fast_on_permission_error_and_caps_collisions(self):
        with tempfile.TemporaryDirectory() as directory:
            attempts = {"n": 0}

            def denied(path, *args, **kwargs):
                attempts["n"] += 1
                raise PermissionError(5, "denied", str(path))

            with mock.patch.object(runtime_lock.os, "mkdir", side_effect=denied):
                with self.assertRaises(PermissionError):
                    with runtime_lock.bounded_tempdir(prefix="zusage-t-", dir=directory):
                        pass
            self.assertEqual(attempts["n"], 1)

            collisions = {"n": 0}

            def occupied(path, *args, **kwargs):
                collisions["n"] += 1
                raise FileExistsError(17, "exists", str(path))

            with mock.patch.object(runtime_lock.os, "mkdir", side_effect=occupied):
                with self.assertRaises(FileExistsError):
                    with runtime_lock.bounded_tempdir(prefix="zusage-t-", dir=directory):
                        pass
            self.assertEqual(collisions["n"], 16)

    def test_bounded_tempdir_tolerates_cleanup_oserror(self):
        with tempfile.TemporaryDirectory() as directory:
            import shutil
            with mock.patch.object(shutil, "rmtree",   # runtime_lock 在清理时才导入 shutil：打在 shutil 模块本身上
                                   side_effect=PermissionError(32, "used by another process")):
                with runtime_lock.bounded_tempdir(prefix="zusage-t-", dir=directory) as created:
                    self.assertTrue(Path(created).is_dir())
            shutil.rmtree(created, ignore_errors=True)

    def test_write_session_state_tolerates_unlink_permission_error(self):
        import token_rate
        with tempfile.TemporaryDirectory() as directory:
            state_file = Path(directory) / "state.json"
            with mock.patch.object(token_rate, "STATE_FILE", str(state_file)), \
                    mock.patch.object(token_rate, "_replace_state_file",
                                      side_effect=PermissionError(5, "replace denied")), \
                    mock.patch.object(token_rate.os, "unlink",
                                      side_effect=PermissionError(32, "sharing violation")):
                token_rate.write_session_state("sess_1", "prompt-submit")

    def test_marker_write_retries_a_bounded_number_of_times_while_pending_zip_and_overlay_writes_fail_fast(self):
        """三处原子写都被拒、临时文件又删不掉：标记写入为并发读者短暂重试（次数有界，仍以原异常
        上抛），待更新包与渲染桥的原子写第一次被拒就上抛；清理失败都不盖住原因。"""
        import pending_zip_patch
        from tests.test_bridge_pending import load_installer
        installer = load_installer()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            marker = root / ".marker.json"
            attempts = []

            def denied_replace(source, target):
                attempts.append(target)
                raise PermissionError(5, "replace denied")

            with mock.patch.object(runtime_lock.os, "replace", side_effect=denied_replace), \
                 mock.patch.object(runtime_lock.os, "unlink",
                                   side_effect=PermissionError(32, "sharing violation")), \
                 mock.patch.object(runtime_lock.time, "sleep") as sleep:
                with self.assertRaises(PermissionError) as ctx:
                    runtime_lock._write_marker(marker, {"ok": True})
                self.assertEqual(ctx.exception.errno, 5)
            self.assertEqual(len(attempts), 20)   # 钉字面值：重试预算调小要在这里变红
            self.assertEqual(sleep.call_count, 19)
            with mock.patch.object(pending_zip_patch.os, "replace",
                                   side_effect=PermissionError(5, "replace denied")), \
                    mock.patch.object(Path, "unlink",
                                      side_effect=PermissionError(32, "sharing violation")):
                with self.assertRaises(PermissionError) as ctx:
                    pending_zip_patch.save_state(root, {"files": {}})
                self.assertEqual(ctx.exception.errno, 5)
            dst = root / "overlay.js"
            with mock.patch.object(installer.os, "replace",
                                   side_effect=PermissionError(5, "replace denied")), \
                    mock.patch.object(Path, "unlink",
                                      side_effect=PermissionError(32, "sharing violation")):
                with self.assertRaises(PermissionError) as ctx:
                    installer._atomic_write(dst, b"payload")
                self.assertEqual(ctx.exception.errno, 5)


if __name__ == "__main__":
    unittest.main()
