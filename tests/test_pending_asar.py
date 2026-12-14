# -*- coding: utf-8 -*-
import contextlib
import ctypes
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import struct
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
# 兼容 `unittest discover -s tests` 与 `python -m unittest tests.test_xxx` 两种调用形态
sys.path.insert(0, str(Path(__file__).resolve().parent))
import symlink_support  # noqa: E402
from tests.helpers.py_test_support import load_module, make_asar  # noqa: E402


class PendingAsarTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.home = self.root / "home"
        self.home.mkdir()
        env = mock.patch.dict(os.environ, {"HOME": str(self.home), "USERPROFILE": str(self.home),
                                           "ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": ""})
        env.start()
        self.addCleanup(env.stop)
        spec = importlib.util.spec_from_file_location("pending_patch_test", ROOT / "patch_install.py")
        self.pi = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.pi)
        self.asar = self.root / "app.asar"
        make_asar(self.asar)
        self.runtime = self.root / "runtime"
        self.runtime.mkdir()
        (self.runtime / "inject-main.cjs").write_text("// fixture", encoding="utf-8")
        self.pi.set_target(self.asar)
        self.pi.set_runtime(self.runtime)
        self.pi._LANG = "en"
        output = contextlib.redirect_stdout(io.StringIO())
        output.__enter__()
        self.addCleanup(output.__exit__, None, None, None)
        process = mock.patch.object(self.pi, "client_running", return_value=False)
        process.start()
        self.addCleanup(process.stop)
        syntax = mock.patch.object(self.pi, "syntax_check", return_value=True)
        syntax.start()
        self.addCleanup(syntax.stop)

    def prepare(self, operation="install"):
        entry = self.pi.entry_bytes_of(self.asar)
        new = self.pi.ZUSAGE_LINE_RE.sub(b"", entry)
        if operation == "install":
            new += self.pi.INJECT_LINE.encode()
        return self.pi.prepare_tmp({"/" + self.pi.ENTRY: new}, operation)

    def upgrade_asar(self, entry=b"console.log('official v2');"):
        """写入"官方升级版"并强制 mtime 前移：升级模拟必须能被 _same_stamp 的 stat 级
        检测发现，而 TEMP 所在卷的写入路径时间戳可能被惰性批更新（实测某卷 50 次连写
        49 次 mtime 相同），同尺寸替换会逃过检测，测试随之偶发失败。真实升级相隔分钟级
        不受影响，这里用显式 utime 换确定性；余量取 2s 以覆盖最粗的 FAT32 mtime 粒度
        （NTFS 100ns / exFAT 10ms / FAT32 2s，更小的余量在粗粒度卷上会被取整回原值）。"""
        make_asar(self.asar, entry)
        st = self.asar.stat()
        os.utime(self.asar, ns=(st.st_atime_ns, st.st_mtime_ns + 2_000_000_000))

    def test_generation_records_source_before_repack_and_atomic_sidecar(self):
        source = self.asar.read_bytes()
        observations = []
        repack = self.pi.repack
        def observe(src, modify, dst):
            self.assertFalse(self.pi.TMP_META.exists())
            observations.append(self.asar.stat().st_mtime_ns)
            return repack(src, modify, dst)
        with mock.patch.object(self.pi, "repack", side_effect=observe), \
                mock.patch.object(self.pi.os, "replace", wraps=self.pi.os.replace) as replace:
            self.prepare()
        meta = json.loads(self.pi.TMP_META.read_text())
        self.assertEqual(meta["source"]["sha256"], hashlib.sha256(source).hexdigest())
        self.assertEqual(meta["source"]["mtime_ns"], observations[0])
        self.assertEqual(meta["tmp"]["sha256"], hashlib.sha256(self.pi.TMP.read_bytes()).hexdigest())
        self.assertEqual(meta["asar"], str(self.asar.resolve()))
        self.assertEqual(meta["operation"], "install")
        self.assertEqual(meta["version"], 1)
        self.assertEqual(self.pi.TMP_META.name, "app.asar.zusage.tmp.json")
        self.assertEqual(Path(replace.call_args.args[1]), self.pi.TMP_META)
        self.assertNotEqual(Path(replace.call_args.args[0]), self.pi.TMP_META)

    def test_upgrade_during_repack_never_replaces_source(self):
        repack = self.pi.repack
        def upgrade(src, modify, dst):
            result = repack(src, modify, dst)
            self.upgrade_asar()
            return result
        with mock.patch.object(self.pi, "repack", side_effect=upgrade), \
                mock.patch.object(self.pi.os, "replace") as replace:
            self.assertFalse(self.pi.install())
        replace.assert_not_called()
        self.assertIn(b"official v2", self.pi.entry_bytes_of(self.asar))
        self.assertFalse(self.pi.TMP_META.exists())

    def test_upgrade_between_entry_read_and_repack_is_rejected(self):
        read = self.pi._archive_snapshot

        def upgrade(path, *, with_hash=False):
            if with_hash:
                self.upgrade_asar()
            return read(path, with_hash=with_hash)

        intent = mock.Mock()
        with mock.patch.object(self.pi, "_archive_snapshot", side_effect=upgrade), \
                mock.patch.object(self.pi, "repack") as repack:
            self.assertFalse(self.pi.install(before_publish=intent))
        intent.assert_not_called()
        repack.assert_not_called()
        self.assertIn(b"official v2", self.pi.entry_bytes_of(self.asar))

    def test_archive_digest_covers_the_entry_bytes_used_for_planning(self):
        body = b"console.log('official v1');" + b" " * 16000
        make_asar(self.asar, files={"package.json": b'{"name":"@zcode/desktop","type":"module"}',
                                    self.pi.ENTRY: body, "tail.bin": b"untouched"})
        original = self.asar.read_bytes()
        updated = original.replace(b"official v1", b"official v2")
        self.assertNotEqual(original, updated)
        stamp = self.pi.file_stamp(self.asar)
        read_package = self.pi._read_relay_package

        def change_entry_after_read(*args):
            self.asar.write_bytes(updated)
            return read_package(*args)

        # Simulate an in-place change that metadata checks cannot distinguish.
        with mock.patch.object(self.pi, "file_stamp", return_value=stamp), \
                mock.patch.object(self.pi, "_stat_stamp", return_value=stamp), \
                mock.patch.object(self.pi, "_read_relay_package", side_effect=change_entry_after_read):
            source, entry, package = self.pi._archive_snapshot(self.asar, with_hash=True)
        self.assertEqual(entry, body)
        self.assertEqual(package["name"], "@zcode/desktop")
        self.assertEqual(source["sha256"], hashlib.sha256(original).hexdigest())
        self.assertEqual(self.asar.read_bytes(), updated)

    def test_finalize_consumes_existing_tmp_without_repacking(self):
        self.prepare()
        with mock.patch.object(self.pi, "repack", side_effect=AssertionError("must not repack")):
            self.assertTrue(self.pi.install(finalize=True))
        self.assertTrue(self.pi.self_check(self.asar))
        self.assertFalse(self.pi.TMP.exists())
        self.assertFalse(self.pi.TMP_META.exists())

    def test_interactive_finalize_shares_one_hash_cache_across_the_precheck_and_lock(self):
        """交互收尾（_install(finalize=True)）把缓存字典传进 finalize_tmp：取锁前预检与锁内
        `_replace_pending` 各调一次 pending_tmp，但大包哈希＋自检只算一次（监控路径经
        issue #72 的 verified 预热本就如此；不带缓存会把秒级纯开销翻倍）。"""
        self.prepare()
        seen = []
        real = self.pi.pending_tmp

        def counting(*args, **kwargs):
            if "verified" in kwargs:   # 只数带缓存的哈希级核对；stat 级核对不带 verified
                seen.append(kwargs["verified"])
            return real(*args, **kwargs)

        with mock.patch.object(self.pi, "pending_tmp", side_effect=counting):
            self.assertTrue(self.pi.install(finalize=True))
        self.assertTrue(seen, "finalize 路径应至少进过一次 pending_tmp")
        self.assertTrue(all(v is not None for v in seen), seen)
        self.assertEqual(len({id(v) for v in seen}), 1, seen)

    def test_finalize_rejects_upgrade_and_keeps_diagnostic_files(self):
        self.prepare()
        self.upgrade_asar()
        with mock.patch.object(self.pi, "repack") as repack:
            self.assertFalse(self.pi.install(finalize=True))
        repack.assert_not_called()
        self.assertIn(b"official v2", self.pi.entry_bytes_of(self.asar))
        self.assertTrue(self.pi.TMP.exists())
        self.assertTrue(self.pi.TMP_META.exists())

    def test_finalize_after_external_upgrade_leaves_no_lock_in_the_new_bundle(self):
        """排定后目标被外部升级换掉：收尾在取目标锁之前就只读判出并放弃。目标锁会在客户端
        目录留下锁文件，而更新器刚换上的新 bundle 在首启前多出任何文件都可能被 Gatekeeper
        判「已损坏」——原先这道核对在 _replace_pending 里，判出时锁文件已经落进新 bundle 了
        （issue #928）。"""
        self.prepare()
        self.upgrade_asar()
        lock = self.asar.with_name(self.asar.name + ".zusage.lock")
        lock.unlink(missing_ok=True)   # 更新器换上的新 bundle：目录里没有本插件留下的任何文件
        with mock.patch.object(self.pi.os, "replace") as replace:
            with self.assertRaises(self.pi.PendingTmpError):
                self.pi.finalize_tmp(operation="install", client_closed=lambda: True)
        replace.assert_not_called()
        self.assertFalse(lock.exists())
        self.assertTrue(self.pi.TMP.exists())

    def test_finalize_precheck_hash_leg_catches_same_stat_tampering(self):
        """排定后目标被同尺寸覆写、stat 快照又被伪造回排定值：stat 腿整体让路，只有内容
        哈希腿能拦（变异 6 存活处——verify_hash 去掉后无人拦）。拦下时锁文件同样不能落。
        快照伪造按路径区分：只伪造 asar，TMP 用真实值。"""
        self.prepare()
        stamp = self.pi.file_stamp(self.asar)
        raw = bytearray(self.asar.read_bytes())
        raw[-1] ^= 1
        self.asar.write_bytes(raw)
        lock = self.asar.with_name(self.asar.name + ".zusage.lock")
        lock.unlink(missing_ok=True)
        real_file_stamp = self.pi.file_stamp

        def forged(path):
            # set_target 会 resolve 路径（/var→/private/var），必须跟模块内的 ASAR 比对
            return stamp if Path(path) == self.pi.ASAR else real_file_stamp(path)

        with mock.patch.object(self.pi, "file_stamp", side_effect=forged), \
                mock.patch.object(self.pi.os, "replace") as replace:
            with self.assertRaises(self.pi.PendingTmpError):
                self.pi.finalize_tmp(operation="install", client_closed=lambda: True)
            replace.assert_not_called()
        self.assertFalse(lock.exists())

    def test_finalize_requires_client_exit_even_when_os_allows_rename(self):
        self.prepare()
        with mock.patch.object(self.pi, "client_running", return_value=True), \
                mock.patch.object(self.pi.os, "replace") as replace:
            self.assertFalse(self.pi.install(finalize=True))
        replace.assert_not_called()

    def test_finalize_rejects_tampered_tmp_and_same_mtime_source(self):
        for target in (self.pi.TMP, self.asar):
            with self.subTest(target=target):
                # Fresh isolated pair for each attempt.
                self.pi.TMP.unlink(missing_ok=True)
                self.pi.TMP_META.unlink(missing_ok=True)
                make_asar(self.asar)
                self.prepare()
                stamp = target.stat()
                raw = bytearray(target.read_bytes())
                raw[-1] ^= 1
                target.write_bytes(raw)
                os.utime(target, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
                with mock.patch.object(self.pi.os, "replace") as replace:
                    self.assertFalse(self.pi.install(finalize=True))
                replace.assert_not_called()

    def test_hash_check_rejects_changed_content_even_with_forged_stat_metadata(self):
        self.prepare()
        raw = bytearray(self.pi.TMP.read_bytes())
        raw[-1] ^= 1
        self.pi.TMP.write_bytes(raw)
        meta = json.loads(self.pi.TMP_META.read_text())
        meta["tmp"].update(self.pi.file_stamp(self.pi.TMP))
        self.pi.TMP_META.write_text(json.dumps(meta))
        with self.assertRaises(self.pi.PendingTmpError):
            self.pi.finalize_tmp()
        self.assertTrue(self.pi.TMP.exists())

    def test_self_check_and_last_source_stat_are_required_before_replace(self):
        self.prepare()
        check = self.pi.self_check
        def upgrade(path, expect=True):
            result = check(path, expect=expect)
            self.upgrade_asar()
            return result
        with mock.patch.object(self.pi, "self_check", side_effect=upgrade), \
                mock.patch.object(self.pi.os, "replace") as replace:
            with self.assertRaises(self.pi.PendingTmpError):
                self.pi.finalize_tmp()
        replace.assert_not_called()

    def test_target_change_does_not_consume_another_installation_tmp(self):
        self.prepare()
        other = self.root / "other"
        other.mkdir()
        other_asar = other / "app.asar"
        make_asar(other_asar)
        (other / self.pi.TMP.name).write_bytes(self.pi.TMP.read_bytes())
        (other / self.pi.TMP_META.name).write_bytes(self.pi.TMP_META.read_bytes())
        self.pi.set_target(other_asar)
        with mock.patch.object(self.pi.os, "replace") as replace:
            self.assertFalse(self.pi.install(finalize=True))
        replace.assert_not_called()
        self.assertNotIn(b"inject-main.cjs", self.pi.entry_bytes_of(other_asar))

    def test_remove_cancels_pending_install_even_if_target_is_not_injected(self):
        self.prepare()
        old_tmp = self.pi.TMP.read_bytes()
        self.assertTrue(self.pi.remove())
        meta = json.loads(self.pi.TMP_META.read_text())
        self.assertEqual(meta["operation"], "cancelled")
        self.assertEqual(self.pi.TMP.read_bytes(), old_tmp)
        with self.assertRaises(self.pi.PendingTmpError):
            self.pi.finalize_tmp()
        self.assertNotIn(b"inject-main.cjs", self.pi.entry_bytes_of(self.asar))

    def capture_publish_journal(self):
        """真实 _publish_pending 的 journal 中间态：拦截 _atomic_tmp_metadata 抓到
        cancelled+publishing 形态；发布照常完成后返回 (journal, 终版 meta)。"""
        seen = []
        real = self.pi._atomic_tmp_metadata
        def observe(meta):
            seen.append(dict(meta))
            return real(meta)
        with mock.patch.object(self.pi, "_atomic_tmp_metadata", side_effect=observe):
            self.prepare()
        self.assertEqual(len(seen), 2)
        journal, final = seen
        self.assertEqual(journal["operation"], "cancelled")
        self.assertTrue(journal.get("publishing"))
        return journal, final

    def test_publishing_journal_is_transient_busy_not_hard_cancel(self):
        # issue #228：publish 的 journal 窗口（cancelled+publishing，期间要全量 hash
        # 大包，可达秒级）恰逢监控轮询时，读到的不是「来源失效」而是发布进行中的
        # 瞬时态——监控必须重试续守到新世代，而不是退出让位。退出让位 + launch_monitor
        # 去重跳过新拉起 = 孤儿 pending，之后重启不再替换（拖 N 轮重启）。
        journal, final = self.capture_publish_journal()
        self.pi._atomic_tmp_metadata(journal)
        with self.assertRaises(self.pi.PendingTmpBusy) as ctx:
            self.pi.pending_tmp(operation=None)
        self.assertIsInstance(ctx.exception, self.pi.PendingTmpError)   # 既有 except PendingTmpError 语义不变
        self.assertEqual(self.pi.pending_operation(), "cancelled")   # 复活/让位判定读到的仍是 cancelled
        self.pi._atomic_tmp_metadata(final)
        self.pi.pending_tmp(operation=None)   # 发布完成：不再 Busy（不抛即通过）

    def test_settled_cancelled_sidecar_stays_hard_cancel(self):
        # 落定的 cancelled（remove 撤销/旧版中断遗留，无 publishing 标记）不是瞬时态：
        # 维持硬取消语义，绝不按可重试处理。
        self.prepare()
        meta = json.loads(self.pi.TMP_META.read_text())
        meta["operation"] = "cancelled"
        self.pi._atomic_tmp_metadata(meta)
        with self.assertRaises(self.pi.PendingTmpError) as ctx:
            self.pi.pending_tmp(operation=None)
        self.assertNotIsInstance(ctx.exception, self.pi.PendingTmpBusy)

    def test_remove_on_injected_target_replaces_only_with_remove_package(self):
        make_asar(self.asar, b"official;" + self.pi.INJECT_LINE.encode())
        self.prepare()
        with mock.patch.object(self.pi.os, "replace", side_effect=PermissionError("locked")):
            self.assertFalse(self.pi.remove())
        # The cancellation sidecar may itself be locked. Retrying remove is safe.
        self.assertTrue(self.pi.remove())
        self.assertNotIn(b"inject-main.cjs", self.pi.entry_bytes_of(self.asar))
        self.assertFalse(self.pi.TMP.exists())

    def test_unknown_tmp_is_neither_installed_deleted_nor_overwritten(self):
        self.pi.TMP.write_bytes(b"user data")
        self.assertFalse(self.pi.install())
        self.assertFalse(self.pi.install(finalize=True))
        self.assertTrue(self.pi.remove())
        self.assertEqual(self.pi.TMP.read_bytes(), b"user data")
        self.assertFalse(self.pi.TMP_META.exists())

    def test_remove_pending_can_be_finalized_but_install_finalize_rejects_it(self):
        make_asar(self.asar, b"official;" + self.pi.INJECT_LINE.encode())
        replace = self.pi.os.replace
        def locked(src, dst):
            if Path(src) == self.pi.TMP:
                raise PermissionError("locked")
            return replace(src, dst)
        with mock.patch.object(self.pi.os, "replace", side_effect=locked):
            self.assertFalse(self.pi.remove())
        self.assertEqual(json.loads(self.pi.TMP_META.read_text())["operation"], "remove")
        self.assertFalse(self.pi.install(finalize=True))
        self.assertTrue(self.pi.finalize_tmp(operation=None))
        self.assertFalse(self.pi.ZUSAGE_LINE_RE.search(self.pi.entry_bytes_of(self.asar)))

    def test_remove_self_check_rejects_injection_from_another_runtime(self):
        other = (self.root / "other-runtime" / "inject-main.cjs").as_uri()
        old_injection = self.pi.INJECT_LINE_TMPL.format(url=other).encode()
        make_asar(self.asar, b"official;" + old_injection)
        source = self.pi.source_fingerprint(self.asar)
        self.pi.TMP.write_bytes(self.asar.read_bytes())
        with self.assertRaises(self.pi.PendingTmpError):
            self.pi.write_tmp_metadata(source, operation="remove")
        with self.assertRaises(self.pi.PendingTmpError):
            self.pi.finalize_tmp(operation=None)
        self.assertTrue(self.pi.TMP.exists())

    def test_unknown_sidecar_is_not_taken_over(self):
        self.pi.TMP_META.write_text('{"user":"data"}')
        self.assertFalse(self.pi.install())
        self.assertFalse(self.pi.remove())
        self.assertEqual(self.pi.TMP_META.read_text(), '{"user":"data"}')

    @unittest.skipUnless(symlink_support.can_create_symlinks(),
                         "os.symlink requires SeCreateSymbolicLinkPrivilege on Windows")
    def test_symlink_tmp_is_not_taken_over(self):
        self.pi.TMP_META.unlink(missing_ok=True)
        user_file = self.root / "user-data"
        user_file.write_bytes(b"user content")
        self.pi.TMP.symlink_to(user_file)
        self.assertFalse(self.pi.install())
        self.assertEqual(user_file.read_bytes(), b"user content")
        self.assertTrue(self.pi.TMP.is_symlink())

    @unittest.skipIf(os.name == "nt", "POSIX permissions")
    def test_stage_install_and_remove_preserve_asar_mode_and_owner(self):
        self.asar.chmod(0o644)
        before = self.asar.stat()
        self.assertTrue(self.pi.install())
        for after in (self.asar.stat(),):
            self.assertEqual(stat.S_IMODE(after.st_mode), 0o644)
            self.assertEqual((after.st_uid, after.st_gid), (before.st_uid, before.st_gid))
        self.assertTrue(self.pi.remove())
        after = self.asar.stat()
        self.assertEqual(stat.S_IMODE(after.st_mode), 0o644)
        self.assertEqual((after.st_uid, after.st_gid), (before.st_uid, before.st_gid))

    def test_failed_install_syntax_cannot_be_manually_finalized(self):
        original = self.asar.read_bytes()
        with mock.patch.object(self.pi, "syntax_check", return_value=False):
            self.assertFalse(self.pi.install())
        self.assertFalse(self.pi.install(finalize=True))
        self.assertEqual(self.asar.read_bytes(), original)
        self.assertFalse(self.pi.TMP.exists())
        self.assertFalse(self.pi.TMP_META.exists())
        self.assertTrue(self.pi.install())

    def test_failed_remove_syntax_cannot_be_finalized(self):
        make_asar(self.asar, b"official;" + self.pi.INJECT_LINE.encode())
        original = self.asar.read_bytes()
        with mock.patch.object(self.pi, "syntax_check", return_value=False):
            self.assertFalse(self.pi.remove())
        with self.assertRaises(self.pi.PendingTmpError):
            self.pi.finalize_tmp(operation=None)
        self.assertEqual(self.asar.read_bytes(), original)
        self.assertTrue(self.pi.remove())

    def test_partial_repack_failure_can_retry_without_orphan_tmp(self):
        def partial(src, modify, dst):
            self.assertNotEqual(dst, self.pi.TMP)
            Path(dst).write_bytes(b"partial package")
            raise OSError("disk full")
        with mock.patch.object(self.pi, "repack", side_effect=partial):
            self.assertFalse(self.pi.install())
        self.assertFalse(self.pi.TMP.exists())
        self.assertFalse(self.pi.TMP_META.exists())
        self.assertEqual(list(self.root.glob(self.pi.TMP.name + ".*.stage")), [])
        self.assertTrue(self.pi.install())

    def test_stale_orphan_stage_is_swept_by_next_prepare(self):
        """issue #191：重打包进程被杀（hook 超时等）时 finally 不执行，泄漏的孤儿
        stage（单次最高约 375MB）由下一次锁内入口按 600s 阈值清扫。"""
        orphan = self.root / (self.pi.TMP.name + ".k7h8e75u.stage")
        orphan.write_bytes(b"orphan")
        old = time.time() - self.pi.STALE_STAGE_SECONDS - 60
        os.utime(orphan, (old, old))
        self.prepare()
        self.assertFalse(orphan.exists())

    def test_fresh_stage_survives_next_prepare(self):
        """移交窗口保护：早于阈值的新 stage 绝不删除——它可能是刚崩溃进程的
        未移交包。桥链在途 stage 前缀（.zusage-bridge-*）本就不匹配本 glob，
        阈值保护的是本链自己的在途窗口；在途 pending 对（TMP/TMP_META）由
        test_sweep_never_touches_pending_pair_even_when_stale 单独守护。"""
        fresh = self.root / (self.pi.TMP.name + ".fresh123.stage")
        fresh.write_bytes(b"fresh")
        self.prepare()
        self.assertTrue(fresh.exists())
        fresh.unlink()

    def test_stale_orphan_stage_is_swept_even_when_publish_is_rejected(self):
        """publish_external_pending 的校验失败路径同样先清扫：桥链转存被拒（如
        pending remove 让位、包体损坏）不能跳过孤儿清理。"""
        orphan = self.root / (self.pi.TMP.name + ".orphan.stage")
        orphan.write_bytes(b"orphan")
        old = time.time() - self.pi.STALE_STAGE_SECONDS - 60
        os.utime(orphan, (old, old))
        garbage = self.root / ".zusage-bridge-garbage.stage"
        garbage.write_bytes(b"not an asar")
        with self.assertRaises(self.pi.PendingTmpError):
            self.pi.publish_external_pending(garbage)
        self.assertFalse(orphan.exists())
        self.assertFalse(garbage.exists())

    @unittest.skipIf(os.name != "nt", "盘符同盘守卫仅适用于 Windows")
    def test_publish_external_pending_drive_guard_normalizes_case_and_relative_paths(self):
        """WDA-141：publish_external_pending 同盘守卫必须归一化盘符大小写与相对路径，
        同时继续拦截真实跨盘 stage（WinError 17）。"""
        # 1) 小写同盘符：绝不能被大小写比较误拒为跨盘（包体无效时应落进校验错误而非跨盘错误）
        stage = self.root / ".zusage-case.stage"
        stage.write_bytes(b"not an asar")
        lower_stage = str(stage)[0].lower() + str(stage)[1:]
        with self.assertRaises(self.pi.PendingTmpError) as lower_err:
            self.pi.publish_external_pending(lower_stage)
        self.assertNotIn("同盘", str(lower_err.exception))
        # 2) 同盘相对路径：resolve 后与 TMP 同盘，绝不能因相对路径 drive=='' 误拒
        rel_stage = self.root / ".zusage-rel.stage"
        rel_stage.write_bytes(b"not an asar")
        prev_cwd = os.getcwd()
        try:
            os.chdir(str(self.root))
            with self.assertRaises(self.pi.PendingTmpError) as rel_err:
                self.pi.publish_external_pending(rel_stage.name)
            self.assertNotIn("同盘", str(rel_err.exception))
        finally:
            os.chdir(prev_cwd)
        # 3) 真实跨盘路径：必须 fail-fast 报同盘错误
        other_drive = "Z:" if self.pi.TMP.resolve().drive.upper() != "Z:" else "Y:"
        with self.assertRaises(self.pi.PendingTmpError) as cross_err:
            self.pi.publish_external_pending(other_drive + "\\cross-drive.stage")
        self.assertIn("同盘", str(cross_err.exception))

    def test_sweep_never_touches_pending_pair_even_when_stale(self):
        """glob 误放宽到无 .stage 后缀时最危险的误删面是在途 pending 对：
        sidecar app.asar.zusage.tmp.json 无 .stage 后缀、真实场景会老化超阈值
        （用户长时间不重启），必须永不被清扫。只 age sidecar——TMP 本体的
        mtime_ns 参与 sidecar 内容指纹，age 它会让 _owned_tmp_metadata 抛
        「no longer belongs to its sidecar」假红。"""
        self.prepare()
        old = time.time() - self.pi.STALE_STAGE_SECONDS - 60
        os.utime(self.pi.TMP_META, (old, old))
        self.prepare()
        self.assertTrue(self.pi.TMP_META.exists(), "在途 pending 元数据不得被清扫")
        self.assertTrue(self.pi.TMP.exists())

    def test_partial_repack_preserves_previous_owned_pending_pair(self):
        self.prepare()
        before = (self.pi.TMP.read_bytes(), self.pi.TMP_META.read_bytes())
        def partial(src, modify, dst):
            Path(dst).write_bytes(b"half-written")
            raise OSError("disk full")
        # 关闭复用判定强制走 repack 路径（issue #120 后：内容一致的待收尾包会先被复用，
        # 到不了 repack；重打包失败场景只剩待收尾包与目标不一致时才会发生）。
        with mock.patch.object(self.pi, "repack", side_effect=partial), \
                mock.patch.object(self.pi, "_reusable_pending_install", return_value=False):
            self.assertFalse(self.pi.install())
        self.assertEqual((self.pi.TMP.read_bytes(), self.pi.TMP_META.read_bytes()), before)
        self.assertTrue(self.pi.install())

    def test_upgrade_during_repack_can_retry_against_new_source(self):
        repack = self.pi.repack
        def upgrade(src, modify, dst):
            repack(src, modify, dst)
            self.upgrade_asar()
        with mock.patch.object(self.pi, "repack", side_effect=upgrade):
            self.assertFalse(self.pi.install())
        self.assertFalse(self.pi.TMP.exists())
        self.assertFalse(self.pi.TMP_META.exists())
        self.assertTrue(self.pi.install())
        self.assertIn(b"official v2", self.pi.entry_bytes_of(self.asar))

    def test_sidecar_write_failure_can_retry_before_and_after_tmp_publication(self):
        atomic = self.pi._atomic_tmp_metadata
        for failure in (1, 2):
            with self.subTest(failure=failure):
                make_asar(self.asar)
                calls = []
                def fail(meta):
                    calls.append(meta)
                    if len(calls) == failure:
                        raise OSError("sidecar write failed")
                    return atomic(meta)
                with mock.patch.object(self.pi, "_atomic_tmp_metadata", side_effect=fail):
                    self.assertFalse(self.pi.install())
                self.assertFalse(self.pi.install(finalize=True))
                self.assertNotIn(b"inject-main.cjs", self.pi.entry_bytes_of(self.asar))
                self.assertTrue(self.pi.install())

    def test_unknown_tmp_is_preserved_after_repack_failure(self):
        self.pi.TMP.write_bytes(b"unknown historical TMP")
        with mock.patch.object(self.pi, "repack", side_effect=OSError("disk full")) as repack:
            self.assertFalse(self.pi.install())
        repack.assert_not_called()
        self.assertEqual(self.pi.TMP.read_bytes(), b"unknown historical TMP")

    def test_cli_dispatches_finalize_flag(self):
        with mock.patch.object(self.pi, "install", return_value=True) as install:
            self.pi.main(["install", "--finalize"])
        install.assert_called_once_with(finalize=True)

    def test_consume_flag_arg_parses_both_forms_and_strips_them(self):
        self.assertEqual(self.pi._consume_flag_arg(["install", "--asar", "/x/app.asar", "--finalize"], "asar"),
                         ("/x/app.asar", ["install", "--finalize"]))
        self.assertEqual(self.pi._consume_flag_arg(["--asar=/x/app.asar", "check"], "asar"),
                         ("/x/app.asar", ["check"]))
        self.assertEqual(self.pi._consume_flag_arg(["install", "--finalize"], "asar"),
                         (None, ["install", "--finalize"]))
        self.assertEqual(self.pi._consume_flag_arg(["--asar"], "asar"), (None, ["--asar"]))   # 缺值：原样保留，不崩
        # 出现多次取最后一次，与常见 CLI 行为一致；--runtime 复用同一套解析逻辑。
        self.assertEqual(self.pi._consume_flag_arg(["--runtime", "/a", "--runtime", "/b"], "runtime"),
                         ("/b", []))
        # 紧随其后的 token 本身像另一个 flag：按缺值处理，原样保留，不误吞成这个 flag 的值。
        self.assertEqual(self.pi._consume_flag_arg(["--asar", "--finalize", "install"], "asar"),
                         (None, ["--asar", "--finalize", "install"]))

    def fresh_module(self):
        """未调用 set_target() 的全新实例：复现 issue #14——standalone 运行时模块级 ASAR
        仍是平台默认猜测路径，而非真实安装位置。"""
        spec = importlib.util.spec_from_file_location("fresh_patch_test", ROOT / "patch_install.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_standalone_without_asar_guesses_default_and_reports(self):
        # issue #14 场景：standalone 在猜错的默认路径上运行 check。曾以 FileNotFoundError
        # 裸崩（测试旧名 …and_crashes 锁的就是那个崩溃）；2026-10-24 起 check() 对坏目标
        # 输出可读提示并以 1 退出，不再抛裸 traceback。
        fresh = self.fresh_module()
        buf = io.StringIO()
        with mock.patch.object(fresh, "ASAR", self.root / "not-the-real-install" / "app.asar"), \
                contextlib.redirect_stdout(buf):
            rc = fresh.main(["check"])
        self.assertEqual(rc, 1)
        self.assertIn("读取 asar 失败", buf.getvalue())

    def test_standalone_asar_flag_fixes_default_path_guess(self):
        fresh = self.fresh_module()
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf), \
                mock.patch.object(fresh, "syntax_check", return_value=True):
            fresh.main(["check", "--asar", str(self.asar)])
        self.assertEqual(fresh.ASAR, self.asar.resolve())
        self.assertIn("asar:", buf.getvalue())

    def test_standalone_zcode_asar_env_fixes_default_path_guess(self):
        fresh = self.fresh_module()
        with mock.patch.dict(os.environ, {"ZCODE_ASAR": str(self.asar)}), \
                contextlib.redirect_stdout(io.StringIO()), \
                mock.patch.object(fresh, "syntax_check", return_value=True):
            fresh.main(["check"])
        self.assertEqual(fresh.ASAR, self.asar.resolve())

    def test_cli_asar_flag_takes_priority_over_env_var(self):
        fresh = self.fresh_module()
        other = self.root / "other.asar"
        make_asar(other)
        with mock.patch.dict(os.environ, {"ZCODE_ASAR": str(other)}), \
                contextlib.redirect_stdout(io.StringIO()), \
                mock.patch.object(fresh, "syntax_check", return_value=True):
            fresh.main(["check", "--asar", str(self.asar)])
        self.assertEqual(fresh.ASAR, self.asar.resolve())

    def test_install_while_running_failure_hint_includes_asar_path(self):
        # 回归：client_running 时原子替换因文件占用失败，提示里的 "手动执行" 命令必须
        # 带上当前真实目标，standalone 复制执行才不会落到默认猜测路径；还要带 --runtime，
        # 否则 install --finalize 会被 sidecar 来源授权校验拒绝（见下面两条端到端用例）。
        # issue #163：脚本本身也要指向运行目录副本——clone 被删后裸文件名无处可解析。
        buf = io.StringIO()
        with mock.patch.object(self.pi, "client_running", return_value=True), \
                mock.patch.object(self.pi, "_replace_pending", side_effect=PermissionError("locked")), \
                mock.patch.object(self.pi, "launch_monitor"), \
                contextlib.redirect_stdout(buf):
            self.assertFalse(self.pi.install())
        output = buf.getvalue()
        self.assertIn(f'--asar "{self.asar.resolve()}"', output)
        self.assertIn(f'--runtime "{self.pi.RUNTIME}"', output)
        tool = self.pi.RUNTIME / "patch_install.py"
        self.assertIn(f'"{sys.executable}" "{tool}"', output)
        if self.pi.IS_WIN:   # 该句仅 Windows 分支输出（darwin 夹具下 win_why 为空）
            self.assertIn("locks app.asar", output)   # Windows「属预期」说明（spec 规则 5）
        self.assertIn("keep any monitor window open", output)   # 夹具 _LANG="en"（setUp）

    def test_remove_failure_hint_includes_asar_path(self):
        self.pi.install()   # 先注入，_remove() 才会走到 _replace_pending
        buf = io.StringIO()
        with mock.patch.object(self.pi, "_replace_pending", side_effect=PermissionError("locked")), \
                contextlib.redirect_stdout(buf):
            self.assertFalse(self.pi.remove())
        output = buf.getvalue()
        self.assertIn(f'--asar "{self.asar.resolve()}"', output)
        self.assertNotIn("--runtime", output)   # remove 不走来源授权的 runtime 校验，不需要
        tool = self.pi.RUNTIME / "patch_install.py"   # issue #163：脚本同款指向运行目录副本
        self.assertIn(f'"{sys.executable}" "{tool}"', output)

    def test_check_pending_tmp_hint_includes_asar_path(self):
        self.prepare()
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            self.pi.check()
        output = buf.getvalue()
        self.assertIn(f'--asar "{self.asar.resolve()}"', output)
        self.assertIn(f'--runtime "{self.pi.RUNTIME}"', output)

    def test_check_pending_remove_tmp_hint_suggests_remove_not_install(self):
        # 回归：待替换 TMP 若是 remove 操作，提示必须是 remove，不能照搬 install --finalize——
        # 那条命令会被 pending_tmp 的操作类型校验拒绝（"no longer authorized"）。
        self.pi.install()   # 先注入，remove 的 TMP 才有意义
        self.prepare(operation="remove")
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            self.pi.check()
        output = buf.getvalue()
        self.assertIn(f'remove --asar "{self.asar.resolve()}"', output)
        self.assertNotIn("install --finalize", output)
        self.assertNotIn("--runtime", output)

    def test_runtime_flag_accepts_relative_path_without_crashing(self):
        # 回归（第三轮复审发现）：--runtime 改为不 resolve 以保字节一致（见上面两条用例）后，
        # LOADER.as_uri() 要求绝对路径，手动敲相对路径会直接崩溃；提示本身回显的永远是
        # 绝对路径不受影响，但命令行参数要对手动输入也宽容。os.path.abspath 补全成绝对路径、
        # 不跟随符号链接解析，两头都不破。--asar 一并指向 fixture，隔离本机真实 ZCode 安装。
        fresh = self.fresh_module()
        with contextlib.redirect_stdout(io.StringIO()):
            fresh.main(["check", "--asar", str(self.asar), "--runtime", "relative/sub/dir"])   # 不应抛出
        self.assertTrue(fresh.RUNTIME.is_absolute())
        self.assertTrue(str(fresh.RUNTIME).endswith(str(Path("relative/sub/dir"))))

    def test_standalone_finalize_without_runtime_flag_is_rejected_by_sidecar(self):
        # 回归（issue #14 复审发现的残留问题）：仅 --asar 不够，install --finalize 还要求
        # sidecar 记录的运行时目录与当前 RUNTIME 一致（pending_tmp 来源授权校验）；standalone
        # 默认 RUNTIME 是脚本自身所在目录，和生成 TMP 时的插件运行时数据目录是两回事。
        self.prepare()   # 用已 set_target/set_runtime 到 self.runtime 的 self.pi 生成待替换 TMP
        other_dir = self.root / "elsewhere"
        other_dir.mkdir()
        fresh = self.fresh_module()
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf), \
                mock.patch.object(fresh, "syntax_check", return_value=True), \
                mock.patch.object(fresh, "client_running", return_value=False):
            result = fresh.main(["install", "--finalize", "--asar", str(self.asar), "--runtime", str(other_dir)])
        self.assertFalse(result)
        self.assertIn("no longer authorized", buf.getvalue())
        self.assertTrue(self.pi.TMP.exists())   # 拒绝收尾；不误删/误替换

    def test_standalone_finalize_with_matching_runtime_flag_succeeds(self):
        # main() 不对 --runtime 做 resolve：和各提示原样回显的 RUNTIME 字节对齐，用户复制
        # 粘贴即可还原成同一个值，不会在符号链接路径上被 resolve 带偏（如 macOS
        # /var -> /private/var）；这里故意用未 resolve 的 self.runtime 验证这一点。
        self.prepare()
        fresh = self.fresh_module()
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf), \
                mock.patch.object(fresh, "syntax_check", return_value=True), \
                mock.patch.object(fresh, "client_running", return_value=False):
            result = fresh.main(["install", "--finalize", "--asar", str(self.asar),
                                "--runtime", str(self.runtime)])
        self.assertTrue(result, buf.getvalue())
        self.assertFalse(self.pi.TMP.exists())

    def test_stamp_fields_platform_contract(self):
        # Windows 的 ctime 是创建时间（无防篡改价值），且杀软过滤驱动下路径 lstat 与
        # 句柄 fstat 恒不一致，必须剔除；POSIX 的 ctime 是 inode 变更时间，保留。
        fields = self.pi._STAMP_FIELDS
        if sys.platform == "win32":
            self.assertNotIn("ctime_ns", fields)
        else:
            self.assertIn("ctime_ns", fields)
        meta = self.prepare()
        for fingerprint in (meta["source"], meta["tmp"]):
            self.assertEqual({key for key in fingerprint if key != "sha256"}, set(fields))

    def legacy_sidecar(self, **changes):
        """改写成升级前的 sidecar：旧版全平台都记录 ctime_ns（Windows 现已不比对）。"""
        meta = json.loads(self.pi.TMP_META.read_text(encoding="utf-8"))
        for field in ("source", "tmp"):
            meta[field]["ctime_ns"] = 1
        meta.update(changes)
        self.pi.TMP_META.write_text(json.dumps(meta), encoding="utf-8")

    def without_ctime(self):
        """按 Windows 字段集运行：Windows 上即实际值，POSIX 上模拟升级后的 Windows。"""
        fields = tuple(key for key in self.pi._STAMP_FIELDS if key != "ctime_ns")
        return mock.patch.object(self.pi, "_STAMP_FIELDS", fields)

    def test_legacy_sidecar_with_ctime_is_finalized_after_upgrade(self):
        # 回归：Windows 剔除 ctime_ns 后，旧 sidecar 多出的字段曾让 hash 复核恒报
        # "pending source/TMP hash mismatch"，收尾被取消。
        self.prepare()
        self.legacy_sidecar()
        with self.without_ctime():
            self.pi.pending_tmp("install", verify_hash=True)
            self.assertTrue(self.pi.install(finalize=True))
        self.assertTrue(self.pi.self_check(self.asar))
        self.assertFalse(self.pi.TMP.exists())

    def test_legacy_sidecar_still_rejects_hash_mismatch(self):
        # 只忽略旧版多出的字段：sha256 与当前字段仍逐一比对。
        meta = self.prepare()
        self.legacy_sidecar(tmp=dict(meta["tmp"], ctime_ns=1, sha256="0" * 64))
        with self.without_ctime(), \
                self.assertRaisesRegex(self.pi.PendingTmpError, "hash mismatch"):
            self.pi.pending_tmp("install", verify_hash=True)
        self.assertTrue(self.pi.TMP.exists())

    def test_reinstall_reclaims_legacy_pending_pair_and_publication_journal(self):
        # 回归：旧 sidecar 曾让重装报 "pending TMP no longer belongs to its sidecar"；
        # 中断发布留下的旧版 journal（previous_tmp 带 ctime_ns）同理。
        for journal in (False, True):
            with self.subTest(journal=journal):
                self.pi.TMP.unlink(missing_ok=True)
                self.pi.TMP_META.unlink(missing_ok=True)
                make_asar(self.asar)
                meta = self.prepare()
                if journal:
                    self.legacy_sidecar(operation="cancelled", publishing=True,
                                        tmp=dict(meta["tmp"], sha256="0" * 64),
                                        previous_tmp=dict(meta["tmp"], ctime_ns=1))
                else:
                    self.legacy_sidecar()
                with self.without_ctime():
                    fresh = self.prepare()
                self.assertNotIn("ctime_ns", fresh["tmp"])

    def test_same_fingerprint_treats_missing_fields_as_mismatch(self):
        current = {"size": 1, "sha256": "a"}
        self.assertTrue(self.pi._same_fingerprint(current, dict(current, ctime_ns=5)))
        self.assertFalse(self.pi._same_fingerprint(current, {"sha256": "a"}))
        self.assertFalse(self.pi._same_fingerprint(current, None))

    def test_valid_identical_pending_is_reused_without_repack_or_rewrite(self):
        # issue #120：客户端持续运行期间每次 SessionStart 自动安装都会走到这里——磁盘上
        # 已有同来源、同运行时、入口内容完全一致的待收尾包时必须复用（stat 级判定），
        # 不得再整包 repack/重写 TMP，也不得重复记录安装意图；替换尝试仍走原有校验链，
        # 运行中被拒后照常拉起监控等待退出收尾。
        self.prepare()
        tmp_bytes = self.pi.TMP.read_bytes()
        meta_bytes = self.pi.TMP_META.read_bytes()
        intent = mock.Mock()
        with mock.patch.object(self.pi, "repack", side_effect=AssertionError("must not repack")), \
                mock.patch.object(self.pi, "client_running", return_value=True), \
                mock.patch.object(self.pi, "launch_monitor") as monitor, \
                mock.patch.object(self.pi.os, "replace", side_effect=PermissionError("locked")):
            self.assertFalse(self.pi.install(before_publish=intent))
        self.assertEqual(self.pi.TMP.read_bytes(), tmp_bytes)
        self.assertEqual(self.pi.TMP_META.read_bytes(), meta_bytes)
        intent.assert_not_called()
        monitor.assert_called_once()

    def test_reused_pending_finalizes_normally_once_client_exits(self):
        self.prepare()
        with mock.patch.object(self.pi, "repack", side_effect=AssertionError("must not repack")), \
                mock.patch.object(self.pi, "launch_monitor"):
            self.assertTrue(self.pi.install())
        self.assertFalse(self.pi.TMP.exists())
        self.assertFalse(self.pi.TMP_META.exists())
        self.assertIn(b";import(", self.pi.entry_bytes_of(self.asar))

    def test_pending_with_divergent_content_is_rebuilt(self):
        # 入口内容与本次安装目标不一致的待收尾包不得复用：按原路径重建并覆盖发布。
        entry = self.pi.entry_bytes_of(self.asar)
        stripped = self.pi.ZUSAGE_LINE_RE.sub(b"", entry)
        self.pi.prepare_tmp({"/" + self.pi.ENTRY: stripped + b"/*divergent*/" + self.pi.INJECT_LINE.encode()})
        real_replace = self.pi.os.replace
        def locked_for_target(src, dst, *args, **kwargs):
            if Path(dst) == self.pi.ASAR:
                raise PermissionError("locked")
            return real_replace(src, dst, *args, **kwargs)
        with mock.patch.object(self.pi, "repack", wraps=self.pi.repack) as repack, \
                mock.patch.object(self.pi, "client_running", return_value=True), \
                mock.patch.object(self.pi, "launch_monitor"), \
                mock.patch.object(self.pi.os, "replace", side_effect=locked_for_target):
            self.assertFalse(self.pi.install())
        repack.assert_called_once()
        self.assertEqual(self.pi.entry_bytes_of(self.pi.TMP), stripped + self.pi.INJECT_LINE.encode())

    def test_pending_becomes_stale_after_official_upgrade_and_is_rebuilt(self):
        # 复用判定的安全底线：官方升级换了 asar（stamp 变化）后，旧待收尾包绝不能
        # 被复用去覆盖新版，必须按新来源重建。
        self.prepare()
        self.upgrade_asar()
        with mock.patch.object(self.pi, "repack", wraps=self.pi.repack) as repack, \
                mock.patch.object(self.pi, "launch_monitor"):
            self.assertTrue(self.pi.install())
        repack.assert_called_once()
        self.assertIn(b"official v2", self.pi.entry_bytes_of(self.asar))
        self.assertIn(b";import(", self.pi.entry_bytes_of(self.asar))

    @unittest.skipIf(sys.platform != "win32", "Windows 过滤驱动 ctime 怪癖回归")
    def test_windows_path_and_handle_stamps_agree_on_fresh_files(self):
        # 曾在 NTFS+杀软环境必现：刚写完的文件路径 stat 与句柄 fstat 的 ctime_ns 不一致，
        # source_fingerprint 直接抛 "file changed before hashing"，安装全流程不可用。
        for _ in range(3):
            make_asar(self.asar)
            self.assertEqual(self.pi.source_fingerprint(self.asar),
                             self.pi.source_fingerprint(self.asar))


class ProtectedTargetTests(unittest.TestCase):
    """issue #130：Windows 的 os.access 看不见 ACL（受保护目录恒报可写），可写性
    判定必须以真实写入探针兜底；否则 hook 会在受保护目录上拉起永远无法收尾的
    无提权 monitor，并给出「无需重试安装」的假承诺，待收尾包永久搁浅。"""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.home = self.root / "home"
        self.home.mkdir()
        env = mock.patch.dict(os.environ, {"HOME": str(self.home), "USERPROFILE": str(self.home),
                                           "ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": ""})
        env.start()
        self.addCleanup(env.stop)
        spec = importlib.util.spec_from_file_location("protected_patch_test", ROOT / "patch_install.py")
        self.pi = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.pi)
        self.pi._LANG = "en"
        self.runtime = self.root / "runtime"
        self.runtime.mkdir()
        (self.runtime / "inject-main.cjs").write_text("// fixture", encoding="utf-8")

    def protected_target(self):
        """建受保护目录夹具：目录对普通用户只读（root 无效，各用例自行 skip）。"""
        directory = self.root / "Program Files" / "ZCode" / "resources"
        directory.mkdir(parents=True)
        asar = directory / "app.asar"
        make_asar(asar)
        os.chmod(directory, 0o555)
        self.addCleanup(os.chmod, directory, 0o755)
        return directory, asar

    def refuse_root(self):
        if os.name == "nt":
            # Windows 的 chmod 只设目录只读属性，并不阻止目录内创建文件——chmod
            # 夹具模拟不了受保护目录；Windows ACL 场景需实机验证（issue #130）。
            self.skipTest("POSIX chmod 夹具在 Windows 上模拟不了受保护目录")
        if os.name == "posix" and os.geteuid() == 0:
            self.skipTest("root 对只读目录仍可写，无法模拟权限拒绝")

    def test_target_writable_probes_real_write_when_access_lies(self):
        # 模拟 Windows os.access 谎报可写：判定必须落到真实写入探针，不依赖 access。
        self.refuse_root()
        directory, asar = self.protected_target()
        self.pi.set_target(asar)
        self.pi.set_runtime(self.runtime)
        with mock.patch.object(self.pi.os, "access", return_value=True):
            self.assertFalse(self.pi.target_writable())
        os.chmod(directory, 0o755)
        self.assertTrue(self.pi.target_writable())
        # 可写目录上探针不得留残余文件。
        self.assertEqual([p.name for p in directory.iterdir()], ["app.asar"])

    def test_target_writable_probe_denial_is_not_writable(self):
        # 全平台可跑（review 二轮）：写入探针本身被拒（Windows ACL 目录的实际
        # 检测形态，chmod 夹具在 Windows 上模拟不了）时必须判不可写；
        # 删掉探针分支的变异在本用例下同样红。
        asar = self.root / "probe-denied.asar"
        make_asar(asar)
        self.pi.set_target(asar)
        self.pi.set_runtime(self.runtime)
        with mock.patch.object(self.pi, "bounded_mkstemp",
                               side_effect=PermissionError(5, "denied")):
            self.assertFalse(self.pi.target_writable())

    def nt_mkstemp_trap(self):
        """issue #360 红测试共用的 Windows stdlib 模拟夹具：os.access 谎报可写、
        TMP_MAX 抬到 Windows 量级（本机 Python 3.13.13+ 已自限 TMP_MAX=20、与平台
        无关，stdlib 自己就会退出，复现不了「无限」）、仅真实 mkstemp 调用窗口内
        把 os.name 翻成 "nt" 激活 stdlib 的 PermissionError 特判（POSIX 上该特判
        不生效，不翻则首次失败即抛；finally 即还原，避免泄漏进 file_lock 的 nt
        分支）。返回 (ExitStack, calls)：with 期间 stdlib 每换一次名计一次数，
        超过 64 即抛 AssertionError 判「仍在无限换名」。"""
        calls = {"n": 0}
        real_next = tempfile._RandomNameSequence.__next__
        real_mkstemp = tempfile.mkstemp
        real_os_name = os.name

        def guarded_next(seq):
            calls["n"] += 1
            if calls["n"] > 64:
                raise AssertionError("mkstemp retried unboundedly (issue #360 hang)")
            return real_next(seq)

        def nt_mkstemp(*args, **kwargs):
            os.name = "nt"
            try:
                return real_mkstemp(*args, **kwargs)
            finally:
                os.name = real_os_name

        stack = contextlib.ExitStack()
        stack.enter_context(mock.patch.object(self.pi.os, "access", return_value=True))
        stack.enter_context(mock.patch.object(tempfile, "TMP_MAX", 2 ** 31 - 1))
        stack.enter_context(mock.patch.object(tempfile._RandomNameSequence, "__next__", guarded_next))
        stack.enter_context(mock.patch.object(tempfile, "mkstemp", nt_mkstemp))
        self.addCleanup(stack.close)
        return stack, calls

    def test_target_writable_does_not_retry_unboundedly(self):
        # issue #360：tempfile._mkstemp_inner 在 Windows 上吞掉 PermissionError 换
        # 随机名重试——旧形态（3.13.12 及更早、3.12 全线、3.14.0-3.14.3）要求
        # os.access 报可写（看不见 ACL 恒报可写）、TMP_MAX 取 Windows 的 2^31-1 ≈
        # 无限挂起；新形态（3.13.13+ 与 3.14.4+）自限 TMP_MAX=20 不再挂起、受保护
        # 目录上最终仍原样抛 PermissionError。受保护目录上的真实写入探针在旧形态
        # 上挂到 SessionStart hook 被宿主 60s 超时击杀。夹具在 POSIX 宿主复现该
        # 路径（nt_mkstemp_trap）；修复前本用例红，修复后探针走单次快错原语、
        # 根本不进 stdlib 名字序列。
        self.refuse_root()
        directory, asar = self.protected_target()
        self.pi.set_target(asar)
        self.pi.set_runtime(self.runtime)
        trap, calls = self.nt_mkstemp_trap()
        with trap:
            self.assertFalse(self.pi.target_writable())
        self.assertEqual(calls["n"], 0)   # 快错原语不消耗 stdlib 名字序列

    def test_pending_meta_write_does_not_retry_unboundedly(self):
        # 待收尾 sidecar（TMP_META，与 asar 同目录）的原子写入同契约（review M3a）：
        # 受保护目录 + os.access 谎报时绝不能回到 stdlib 的无限换名路径，必须
        # 单次快错 PermissionError（post-fix 行为；修复前 stdlib 循环触发 trap 上限）。
        self.refuse_root()
        directory, asar = self.protected_target()
        self.pi.set_target(asar)
        self.pi.set_runtime(self.runtime)
        trap, calls = self.nt_mkstemp_trap()
        with trap:
            with self.assertRaises(PermissionError):
                self.pi._atomic_tmp_metadata({"state": "publishing"})
        self.assertEqual(calls["n"], 0)

    def test_prepare_tmp_stage_write_does_not_retry_unboundedly(self):
        # 待收尾包 repack 的 stage（TMP，与 asar 同目录）同契约（review M3b）：
        # install 链第一步的 stage 创建在受保护目录上单次快错，不进换名重试。
        self.refuse_root()
        directory, asar = self.protected_target()
        self.pi.set_target(asar)
        self.pi.set_runtime(self.runtime)
        trap, calls = self.nt_mkstemp_trap()
        with trap:
            with self.assertRaises(PermissionError):
                self.pi._prepare_tmp({"/" + self.pi.ENTRY: b"payload"})
        self.assertEqual(calls["n"], 0)

    def test_bounded_mkstemp_creates_usable_file(self):
        # 正常路径与 tempfile.mkstemp 同形态：返回可用 fd 与带前缀的同目录路径。
        fd, name = self.pi.bounded_mkstemp(prefix=".zusage-probe-test.", dir=self.runtime)
        try:
            self.assertTrue(str(Path(name).parent) == str(self.runtime))
            self.assertIn(".zusage-probe-test.", os.path.basename(name))
            os.write(fd, b"payload")
            os.close(fd)
            self.assertEqual(Path(name).read_bytes(), b"payload")
        finally:
            Path(name).unlink(missing_ok=True)

    def test_bounded_mkstemp_fd_is_binary(self):
        # 与 tempfile.mkstemp 同约定的另一半：返回的 fd 是二进制的。Windows 上 os.open 不带
        # O_BINARY 是 CRT 文本模式，裸 os.write 会把每个 LF 翻成 CRLF——经它落盘的 UTF-16
        # 从第一个换行起错位（schtasks /XML 报 (1,41)）。载荷覆盖 LF、CRLF、Ctrl-Z 与 UTF-16LE 的换行。
        payload = b"a\nb\r\nc\x1ad>\x00\n\x00<"
        fd, name = self.pi.bounded_mkstemp(prefix=".zusage-bin.", dir=self.runtime)
        try:
            os.write(fd, payload)
            os.close(fd)
            self.assertEqual(Path(name).read_bytes(), payload)
        finally:
            Path(name).unlink(missing_ok=True)

    def test_bounded_mkstemp_permission_error_is_single_attempt(self):
        # PermissionError 必须第一次就原样抛出（Windows ACL 快错），绝不换名重试
        # ——重试正是 issue #360 的挂起机制。
        attempts = {"n": 0}

        def denied(path, flags, *args, **kwargs):
            attempts["n"] += 1
            raise PermissionError(5, "denied", str(path))

        with mock.patch.object(self.pi.os, "open", side_effect=denied):
            with self.assertRaises(PermissionError):
                self.pi.bounded_mkstemp(prefix=".zusage-x.", dir=self.runtime)
        self.assertEqual(attempts["n"], 1)

    def test_bounded_mkstemp_caps_name_collisions(self):
        # 只有 FileExistsError（随机名碰撞）才换名重试，至多 _MKSTEMP_ATTEMPTS 次，
        # 与 stdlib 的 TMP_MAX(2^31) 次行为划清界限。断言字面量而非读被测常量，
        # 防同义反复（review M2：常量被改坏时测试必须红）。
        collisions = {"n": 0}

        def occupied(path, flags, *args, **kwargs):
            collisions["n"] += 1
            raise FileExistsError(17, "exists", str(path))

        with mock.patch.object(self.pi.os, "open", side_effect=occupied):
            with self.assertRaises(FileExistsError):
                self.pi.bounded_mkstemp(prefix=".zusage-x.", dir=self.runtime)
        self.assertEqual(collisions["n"], 16)

    def test_bounded_mkstemp_never_reuses_name_without_unlink(self):
        # replace-failed 移交窗口内崩溃会留下同前缀 stage 残留：名字若不随机，
        # 残留会让后续所有 stage 创建永久 FileExistsError（review M7）。
        # 连续两次创建（不删前者）必须得到不同名字。
        fd1, name1 = self.pi.bounded_mkstemp(prefix=".zusage-u.", dir=self.runtime)
        try:
            fd2, name2 = self.pi.bounded_mkstemp(prefix=".zusage-u.", dir=self.runtime)
            try:
                os.close(fd2)
                self.assertNotEqual(name1, name2)
            finally:
                Path(name2).unlink(missing_ok=True)
        finally:
            os.close(fd1)
            Path(name1).unlink(missing_ok=True)

    def test_install_on_access_lying_target_hints_instead_of_spawning_monitor(self):
        # issue #130 主链：受保护目录上已有（提权执行排定的）有效待收尾包时，复用
        # 判定命中、跳过重打包直抵 replace；os.access 谎报可写会让 replace 失败后
        # 拉起无提权 monitor——它永远无法收尾，还占着实例锁挡住提权重跑重建。
        # 锁文件按提权执行残留预建，否则 install() 在锁阶段就失败、走不到这条链。
        self.refuse_root()
        directory, asar = self.protected_target()
        self.pi.set_target(asar)
        self.pi.set_runtime(self.runtime)
        os.chmod(directory, 0o755)
        with contextlib.redirect_stdout(io.StringIO()):
            self.pi.prepare_tmp({"/" + self.pi.ENTRY:
                                 self.pi.entry_bytes_of(asar) + self.pi.INJECT_LINE.encode()})
            with self.pi._target_lock():
                pass
        os.chmod(directory, 0o555)
        with mock.patch.object(self.pi.os, "access", return_value=True), \
                mock.patch.object(self.pi, "client_running", return_value=True), \
                mock.patch.object(self.pi, "launch_monitor") as launch:
            with contextlib.redirect_stdout(io.StringIO()):
                ok = self.pi.install()
        self.assertFalse(ok)
        launch.assert_not_called()
        # 待收尾包必须原样保留：提权重跑复用它，秒级重建收尾监控。
        self.assertTrue(self.pi.TMP.exists())
        self.assertTrue(self.pi.TMP_META.exists())

    def test_access_check_still_blocks_readonly_asar_in_writable_dir(self):
        # os.access 快速判定必须保留（review 变异 M2）：目录可写但 asar 文件本身
        # 只读时（Windows 上 asar 被设只读属性即此场景），只靠写入探针会误报可写。
        if os.name == "posix" and os.geteuid() == 0:
            self.skipTest("root 对只读文件仍可写，无法模拟权限拒绝")
        asar = self.root / "readonly.asar"
        make_asar(asar)
        self.pi.set_target(asar)
        self.pi.set_runtime(self.runtime)
        os.chmod(asar, 0o444)
        self.addCleanup(os.chmod, asar, 0o644)
        self.assertFalse(self.pi.target_writable())

    def test_is_elevated_matches_identity(self):
        # IS_WIN 显式压成 False 钉 POSIX 分支：真实 Windows 上 geteuid 的 patch
        # 管不到 windll 路径，不压会在非提权 Windows 上必红（review 二轮）；
        # Windows 分支由隔壁用例全 mock 覆盖。
        with mock.patch.object(self.pi, "IS_WIN", False):
            if os.name == "posix":
                self.assertEqual(self.pi.is_elevated(), os.geteuid() == 0)
            else:
                # Windows 没有 geteuid：探测失败按无提权。
                self.assertFalse(self.pi.is_elevated())
            with mock.patch.object(self.pi.os, "geteuid", return_value=0, create=True):
                self.assertTrue(self.pi.is_elevated())
            with mock.patch.object(self.pi.os, "geteuid", side_effect=AttributeError, create=True):
                self.assertFalse(self.pi.is_elevated())

    def test_is_elevated_windows_branch_uses_shell_check(self):
        windll = mock.Mock()
        windll.shell32.IsUserAnAdmin.return_value = 1
        with mock.patch.object(self.pi, "IS_WIN", True), \
                mock.patch.object(ctypes, "windll", windll, create=True):
            self.assertTrue(self.pi.is_elevated())
            # False 方向必须同在补丁作用域内断言：出了 with IS_WIN 已还原，
            # 走的是 POSIX 分支，守护不到 Windows 分支（review 变异 M5）。
            windll.shell32.IsUserAnAdmin.return_value = 0
            self.assertFalse(self.pi.is_elevated())


class CliExitCodeTests(unittest.TestCase):
    """issue #163 review：`sys.exit(main())` 把 bool 直接当退出码——True→1（失败）、
    False→0（成功）正好颠倒。手动收尾命令（install --finalize）的脚本化判断全靠
    退出码，成功失败颠倒会让人误判收尾结果。（夹具全是未注入 asar：check 不触发
    syntax_check、finalize 失败路径到不了 node，无 Node 环境也能运行。）"""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.home = self.root / "home"
        self.home.mkdir()
        env = mock.patch.dict(os.environ, {"HOME": str(self.home), "USERPROFILE": str(self.home),
                                           "ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": ""})
        env.start()
        self.addCleanup(env.stop)

    def run_cli(self, *argv):
        return subprocess.run(
            [sys.executable, "-B", str(ROOT / "patch_install.py"), *argv],
            capture_output=True, env=dict(os.environ), timeout=60)

    def test_check_exit_code_distinguishes_success_and_failure(self):
        asar = self.root / "app.asar"
        make_asar(asar)
        ok = self.run_cli("check", "--asar", str(asar))
        self.assertEqual(ok.returncode, 0, ok.stderr.decode("utf-8", "replace"))
        bad = self.run_cli("check", "--asar", str(self.root / "missing.asar"))
        self.assertEqual(bad.returncode, 1, bad.stdout.decode("utf-8", "replace"))

    def test_finalize_exit_code_is_zero_only_on_success(self):
        # install --finalize 无 pending 时优雅失败（False）：退出码必须是 1 而不是 0。
        asar = self.root / "app.asar"
        make_asar(asar)
        denied = self.run_cli("install", "--finalize", "--asar", str(asar),
                              "--runtime", str(self.root / "runtime"))
        self.assertEqual(denied.returncode, 1, denied.stdout.decode("utf-8", "replace"))


def _node_like_exe():
    """语法检查探针用可执行：PATH 上的 node，其次本机 ZCode 桌面安装——
    ELECTRON_RUN_AS_NODE=1 的 ZCode.exe 就是 node（syntax_check 生产路径同款）。
    D:\\Program Files\\ZCode 是本开发机的安装位置，仅为让 node-less 开发机跑起
    真实语法检查；其它机器 is_file() 落空自动跳过，无行为影响。"""
    node = shutil.which("node")
    if node:
        return Path(node)
    if sys.platform == "win32":
        for root in (Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "ZCode",
                     Path(r"D:\Program Files\ZCode")):
            exe = root / "ZCode.exe"
            if exe.is_file():
                return exe
    return None


@unittest.skipUnless(_node_like_exe(), "需要 Node（或 ZCode.exe 当 node）跑真实语法检查")
class SyntaxCheckTests(unittest.TestCase):
    def test_esm_entry_passes_with_mjs_temp_suffix(self):
        # issue #255：入口是 ESM（package.json type:module），语法检查临时文件落在无
        # type:module 上下文的插件目录，.js 后缀按 CJS goal 解析、顶层 import 必然误报，
        # 挡死 install/remove 收尾校验；.mjs 强制 ESM goal，不依赖各 node/Electron 构建
        # 的模块语法探测默认值（新版 node 探测兜底时 .js 恰好也能过，不能只测默认环境）。
        # 反向也成立：CJS 语句（require/module.exports）在 ESM goal 下只是普通调用/
        # 成员表达式，入口若回退 CJS 同样不误报——两个方向都断言。
        spec = importlib.util.spec_from_file_location("pending_patch_esm", ROOT / "patch_install.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        module._LANG = "en"
        exe = _node_like_exe()
        module.ZCODE_EXE = exe
        # ZCode 0.17.1 等 Electron 构建不开模块语法探测（实测 .js 必误报），用
        # --no-experimental-detect-module 复现该模式；旧 node 无此开关则只测默认环境。
        # 探针必须 ELECTRON_RUN_AS_NODE=1：裸跑 ZCode.exe 会拉起完整桌面实例（单实例
        # 让位的退出码会让门控恒真、无 timeout 还可能挂起套件）。
        try:
            probe = subprocess.run([str(exe), "--no-experimental-detect-module", "-e", ""],
                                   capture_output=True, timeout=30,
                                   env=dict(os.environ, ELECTRON_RUN_AS_NODE="1"))
            no_detect = probe.returncode == 0
        except subprocess.TimeoutExpired:   # 慢环境兜底：按开关不可用处理，降级只测默认环境
            no_detect = False
        esm = b'import { join } from "node:path"\nconsole.log(join("a", "b"))\n'
        cjs = b'const path = require("path")\nmodule.exports = path.join("a", "b")\n'
        cases = [("default/esm", {}, esm), ("default/cjs-shape", {}, cjs)]
        if no_detect:
            cases += [("no-detect/esm", {"NODE_OPTIONS": "--no-experimental-detect-module"}, esm),
                      ("no-detect/cjs-shape", {"NODE_OPTIONS": "--no-experimental-detect-module"}, cjs)]
            # 负向对照：证明 no-detect 环境确实复现 issue #255 的误报模式——同源 .js 仍
            # 必红。守住本测试的判别力：上游 node 行为变化让模拟失真时这里先响。
            with tempfile.TemporaryDirectory() as neg_dir:
                fd, js_name = tempfile.mkstemp(prefix=".entry-check.", suffix=".js", dir=neg_dir)
                with os.fdopen(fd, "wb") as neg_stream:
                    neg_stream.write(esm)
                neg = subprocess.run([str(exe), "--check", js_name], capture_output=True, timeout=60,
                                     env=dict(os.environ, ELECTRON_RUN_AS_NODE="1",
                                              NODE_OPTIONS="--no-experimental-detect-module"))
            with self.subTest(source="no-detect/.js-repro"):
                self.assertNotEqual(neg.returncode, 0)
        for name, extra, src in cases:
            with self.subTest(source=name):
                module.entry_bytes_of = lambda path, _src=src: _src
                with mock.patch.dict(os.environ, extra), \
                        contextlib.redirect_stdout(io.StringIO()):   # 收敛 [check] 进度打印
                    self.assertTrue(module.syntax_check(None))

    def test_failure_diagnostic_survives_non_utf8_locale(self):
        # Node 恒写 UTF-8：语法错误回显的源码行/路径含非 ASCII 时，按区域编码解码会让 Windows
        # 读线程崩溃（stderr 变 None → AttributeError）或解成乱码；打印回显也不能因输出编码再崩。
        # 放进强制非 UTF-8 区域编码的解释器里跑，任何平台都能区分新旧实现；参数一律 ASCII 转义。
        # 输出编码能表示的字符原样显示，表示不了的才转义。
        source = ascii('const 名字 = "中文" +;\n')
        probe = ("import importlib.util, sys\n"
                 "from pathlib import Path\n"
                 "spec = importlib.util.spec_from_file_location('probe', sys.argv[1])\n"
                 "module = importlib.util.module_from_spec(spec)\n"
                 "spec.loader.exec_module(module)\n"
                 "module._LANG = 'en'\n"
                 "module.ZCODE_EXE = Path(sys.argv[2])\n"
                 f"module.entry_bytes_of = lambda path: {source}.encode('utf-8')\n"
                 "print('RESULT', module.syntax_check(None))\n")
        ascii_only = {"LC_ALL": "C", "PYTHONUTF8": "0", "PYTHONCOERCECLOCALE": "0", "PYTHONIOENCODING": "ascii"}
        for overrides, shown in ((ascii_only, r"\u540d"), ({"PYTHONIOENCODING": "utf-8"}, "名")):
            with self.subTest(env=overrides):
                out = subprocess.run([sys.executable, "-B", "-c", probe, str(ROOT / "patch_install.py"),
                                      str(_node_like_exe())], capture_output=True,
                                     env=dict(os.environ, **overrides), timeout=60)
                stdout = out.stdout.decode("utf-8", "replace")
                self.assertEqual(out.returncode, 0, out.stderr.decode("utf-8", "replace"))
                self.assertIn("RESULT False", stdout)
                self.assertIn(shown, stdout)   # 回显的源码行（“名”）没被解坏


class ProtectedLockOrderAndSyntaxTests(ProtectedTargetTests):
    """深化修复回归（issue #360 衍生）：
    1) 全新受保护目录（尚无 app.asar.zusage.lock）上 install() 必须先走 target_writable()
       并输出 sudo_hint()，绝不能先抢 _target_lock() 报「安装锁获取失败」；
    2) syntax_check 在 HERE 目录受 ACL 保护时走 bounded_mkstemp 快错跳过，绝不进
       stdlib tempfile.mkstemp 的 Windows 无限换名循环。"""

    def test_install_on_fresh_protected_target_prints_sudo_hint_without_lock_error(self):
        self.refuse_root()
        _directory, asar = self.protected_target()
        self.pi.set_target(asar)
        self.pi.set_runtime(self.runtime)
        buf = io.StringIO()
        with mock.patch.object(self.pi.os, "access", return_value=True), \
                contextlib.redirect_stdout(buf):
            ok = self.pi.install()
        output = buf.getvalue()
        self.assertFalse(ok)
        self.assertNotIn("Cannot acquire install lock", output)
        self.assertIn("sudo", output)

    def test_syntax_check_on_protected_here_dir_skips_without_unbounded_retry(self):
        self.refuse_root()
        directory, asar = self.protected_target()
        fake_exe = self.root / "fake-zcode-node"
        fake_exe.write_bytes(b"#!/bin/sh\nexit 0\n")
        fake_exe.chmod(0o755)
        self.pi.set_target(asar)
        self.pi.set_runtime(self.runtime)
        self.pi.HERE = directory
        self.pi.ZCODE_EXE = fake_exe
        trap, calls = self.nt_mkstemp_trap()
        buf = io.StringIO()
        with trap, contextlib.redirect_stdout(buf):
            ok = self.pi.syntax_check(asar)
        self.assertTrue(ok)
        self.assertEqual(calls["n"], 0)
        self.assertIn("syntax check failed to run", buf.getvalue())


ASSET = "/renderer/assets/styles-abc.js"
ASSET_BYTES = b"original renderer asset"


class SingleTransactionTests(unittest.TestCase):
    """归档单事务：写入期摘要、进程内校验复用与旁路改写并入。"""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()   # macOS 的 /var 是符号链接，set_target 会 resolve
        self.home = self.root / "home"
        self.home.mkdir()
        env = mock.patch.dict(os.environ, {"HOME": str(self.home), "USERPROFILE": str(self.home),
                                           "ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": ""})
        env.start()
        self.addCleanup(env.stop)
        spec = importlib.util.spec_from_file_location("single_transaction_test", ROOT / "patch_install.py")
        self.pi = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.pi)
        self.asar = self.root / "app.asar"
        make_asar(self.asar, files={"out/main/index.js": b"console.log('official v1');",
                                    ASSET.lstrip("/"): ASSET_BYTES})
        self.runtime = self.root / "runtime"
        self.runtime.mkdir()
        (self.runtime / "inject-main.cjs").write_text("// fixture", encoding="utf-8")
        self.pi.set_target(self.asar)
        self.pi.set_runtime(self.runtime)
        self.pi._LANG = "en"
        output = contextlib.redirect_stdout(io.StringIO())
        output.__enter__()
        self.addCleanup(output.__exit__, None, None, None)
        for target, kwargs in (("client_running", {"return_value": False}),
                               ("syntax_check", {"return_value": True}),
                               ("launch_monitor", {"return_value": None})):
            patched = mock.patch.object(self.pi, target, **kwargs)
            patched.start()
            self.addCleanup(patched.stop)

    def reset(self, files=None, unpacked=False):
        """还原成未注入的夹具归档：mtime 显式前移，免得同尺寸重写逃过身份戳比对。"""
        for leftover in self.root.glob("app.asar.zusage.tmp*"):
            leftover.unlink()
        make_asar(self.asar, files=files if files is not None else {
            "out/main/index.js": b"console.log('official v1');", ASSET.lstrip("/"): ASSET_BYTES}, unpacked=unpacked)
        st = self.asar.stat()
        os.utime(self.asar, ns=(st.st_atime_ns, st.st_mtime_ns + 2_000_000_000))

    def entry(self):
        return self.pi.entry_bytes_of(self.asar)

    def packed(self, path, archive=None):
        with open(archive or self.asar, "rb") as stream:
            header, base = self.pi.read_header(stream)
            node = dict(self.pi.iter_files(header))[path]
            stream.seek(base + int(node["offset"]))
            return stream.read(node["size"])

    def plan(self, modify=None, source=None):
        """与本次来源一致的合法钩子返回值。"""
        return lambda: {"source": self.pi.source_fingerprint(self.asar) if source is None else source,
                        "modify": {ASSET: b"bridge bytes"} if modify is None else modify}

    def test_repack_streams_same_bytes_as_reference(self):
        files = {"out/main/index.js": b"console.log('official v1');", "package.json": b'{"name":"@zcode/desktop"}',
                 "a/b/big.bin": bytes(range(256)) * 30000,   # 大于 BLOCK，走分块读
                 "a/small.txt": b"tiny", "z/last.js": b"export const q=1;"}
        make_asar(self.asar, files=files)
        modify = {"/a/small.txt": b"replaced contents", "/a/b/big.bin": b"now small"}
        # 参考实现 = 改动前的算法：整包拼在内存里、头写完后一次写出
        with open(self.asar, "rb") as src:
            header, base = self.pi.read_header(src)
            header = json.loads(json.dumps(header))
            nodes = dict(self.pi.iter_files(header))
            parts, offset = [], 0
            for p, node in nodes.items():
                if p in modify:
                    data = modify[p]
                    node["size"] = len(data)
                    node["integrity"] = self.pi.compute_integrity(data)
                else:
                    src.seek(base + int(node["offset"]))
                    data = src.read(node["size"])
                node["offset"] = str(offset)
                parts.append(data)
                offset += len(data)
            raw = json.dumps(header, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        d = len(raw)
        c = (d + 4 + self.pi.ALIGN - 1) // self.pi.ALIGN * self.pi.ALIGN
        reference = struct.pack("<4I", 4, c + 4, c, d) + raw + b"\0" * (c - d - 4) + b"".join(parts)
        out = self.root / "repacked.asar"
        self.assertEqual(self.pi.repack(self.asar, modify, out), out)
        self.assertEqual(out.read_bytes(), reference)

    def test_repack_digest_matches_file_without_reread(self):
        out = self.root / "repacked.asar"
        with self.pi._repack_digest() as sink:
            self.pi.repack(self.asar, {ASSET: b"bridge bytes"}, out)
        self.assertEqual(sink.size, out.stat().st_size)
        self.assertEqual(sink.hash.hexdigest(), hashlib.sha256(out.read_bytes()).hexdigest())
        # 摘要接收方只在持有期间有效：其后的 repack 不再喂
        with self.pi._repack_digest() as second:
            pass
        self.pi.repack(self.asar, {}, self.root / "second.asar")
        self.assertEqual(second.size, 0)

    def test_prepare_hashes_only_the_source_archive(self):
        with mock.patch.object(self.pi, "source_fingerprint", wraps=self.pi.source_fingerprint) as hashes:
            meta = self.pi.prepare_tmp({"/" + self.pi.ENTRY: self.entry() + self.pi.INJECT_LINE.encode()})
        self.assertEqual([Path(call.args[0]) for call in hashes.call_args_list], [self.asar])
        digest = hashlib.sha256(self.pi.TMP.read_bytes()).hexdigest()
        self.assertEqual(meta["tmp"]["sha256"], digest)
        sidecar = json.loads(self.pi.TMP_META.read_text())
        self.assertEqual(sidecar["tmp"]["sha256"], digest)
        self.assertEqual(sidecar["tmp"]["ino"], self.pi.TMP.stat().st_ino, "身份戳须是 rename 之后的 TMP")

    def test_digest_falls_back_when_repack_is_a_stand_in(self):
        real = self.pi.repack
        prebuilt = self.root / "prebuilt.asar"
        real(self.asar, {"/" + self.pi.ENTRY: self.entry() + self.pi.INJECT_LINE.encode()}, prebuilt)

        def stand_in(src, modify, dst):   # 不经写入期摘要：直接搬一份预先生成好的包
            shutil.copyfile(prebuilt, dst)
        with mock.patch.object(self.pi, "repack", side_effect=stand_in), \
                mock.patch.object(self.pi, "source_fingerprint", wraps=self.pi.source_fingerprint) as hashes:
            meta = self.pi.prepare_tmp({"/" + self.pi.ENTRY: self.entry() + self.pi.INJECT_LINE.encode()})
        hashed = [Path(call.args[0]) for call in hashes.call_args_list]
        self.assertEqual(len(hashed), 3, "来源、stage、落成后的 TMP 各整包回读一次")
        self.assertIn(self.pi.TMP, hashed)
        self.assertEqual(meta["tmp"]["sha256"], hashlib.sha256(self.pi.TMP.read_bytes()).hexdigest())

    def test_stage_touched_after_digest_is_rejected(self):
        real_stage = self.pi._repack_stage

        def stage_then_touch(stage, modify):
            fingerprint = real_stage(stage, modify)
            with open(stage, "ab") as stream:
                stream.write(b"\0")
            return fingerprint
        with mock.patch.object(self.pi, "_repack_stage", side_effect=stage_then_touch), \
                mock.patch.object(self.pi.os, "replace") as replace:
            with self.assertRaises(self.pi.PendingTmpError):
                self.pi.prepare_tmp({"/" + self.pi.ENTRY: self.entry() + self.pi.INJECT_LINE.encode()})
        replace.assert_not_called()
        self.assertFalse(self.pi.TMP.exists())
        self.assertFalse(self.pi.TMP_META.exists())
        self.assertNotIn(self.pi.INJECT_LINE.encode(), self.entry())

    def test_install_hashes_source_once_and_repacks_once(self):
        with mock.patch.object(self.pi, "source_fingerprint", wraps=self.pi.source_fingerprint) as hashes, \
                mock.patch.object(self.pi, "_archive_snapshot", wraps=self.pi._archive_snapshot) as snapshots, \
                mock.patch.object(self.pi, "repack", wraps=self.pi.repack) as repack, \
                mock.patch.object(self.pi.os, "replace", wraps=os.replace) as replace:
            self.assertTrue(self.pi.install())
        self.assertEqual(snapshots.call_args_list, [mock.call(self.asar), mock.call(self.asar, with_hash=True)])
        hashes.assert_not_called()
        self.assertEqual(repack.call_count, 1)
        self.assertEqual((Path(replace.call_args.args[0]), Path(replace.call_args.args[1])), (self.pi.TMP, self.asar))
        self.assertIn(self.pi.INJECT_LINE.encode(), self.entry())
        self.assertFalse(self.pi.TMP_META.exists())

    def test_reused_pending_package_is_fully_verified_before_replace(self):
        self.pi.prepare_tmp({"/" + self.pi.ENTRY: self.entry() + self.pi.INJECT_LINE.encode()})
        with mock.patch.object(self.pi, "source_fingerprint", wraps=self.pi.source_fingerprint) as hashes, \
                mock.patch.object(self.pi, "repack", side_effect=AssertionError("must not repack")):
            self.assertTrue(self.pi.install())
        # 复用磁盘上的包，替换前各整包核验一次来源与 TMP。
        self.assertEqual([Path(call.args[0]) for call in hashes.call_args_list], [self.asar, self.pi.TMP])
        self.assertIn(self.pi.INJECT_LINE.encode(), self.entry())

    def test_remove_hashes_source_once_after_a_fresh_package(self):
        self.assertTrue(self.pi.install())
        with mock.patch.object(self.pi, "source_fingerprint", wraps=self.pi.source_fingerprint) as hashes, \
                mock.patch.object(self.pi, "_archive_snapshot", wraps=self.pi._archive_snapshot) as snapshots, \
                mock.patch.object(self.pi, "repack", wraps=self.pi.repack) as repack:
            self.assertTrue(self.pi.remove())
        self.assertEqual(snapshots.call_args_list, [mock.call(self.asar), mock.call(self.asar, with_hash=True)])
        hashes.assert_not_called()
        self.assertEqual(repack.call_count, 1)
        self.assertNotIn(self.pi.INJECT_LINE.encode(), self.entry())

    def test_install_merges_extra_modify_into_the_same_repack(self):
        with mock.patch.object(self.pi, "repack", wraps=self.pi.repack) as repack:
            self.assertTrue(self.pi.install(extra_modify=self.plan()))
        self.assertEqual(repack.call_count, 1)
        modify = repack.call_args.args[1]
        self.assertEqual(modify[ASSET], b"bridge bytes")
        self.assertEqual(modify["/" + self.pi.ENTRY].count(self.pi.INJECT_LINE.encode()), 1)
        self.assertEqual(self.packed(ASSET), b"bridge bytes")
        self.assertIn(self.pi.INJECT_LINE.encode(), self.entry())

    def test_install_ignores_extra_modify_it_cannot_trust(self):
        entry = "/" + self.pi.ENTRY
        other = self.pi.source_fingerprint(self.asar)

        def raises():
            raise RuntimeError("bridge planner exploded")
        cases = {
            "no plan": lambda: None,
            "not a dict": lambda: [ASSET],
            "raises": raises,
            "modify not a dict": lambda: {"source": other, "modify": "nope"},
            "modify empty": lambda: {"source": other, "modify": {}},
            "source missing": lambda: {"modify": {ASSET: b"bridge bytes"}},
            "source sha differs": lambda: {"source": dict(other, sha256="0" * 64), "modify": {ASSET: b"bridge bytes"}},
            "source is another file": self.plan(source=self.pi.source_fingerprint(self.runtime / "inject-main.cjs")),
            "path missing from archive": self.plan(modify={"/nope/styles.js": b"bridge bytes"}),
            "path touches the entry": self.plan(modify={entry: b"evil entry"}),
            "entry smuggled next to a good path": self.plan(modify={ASSET: b"bridge bytes", entry: b"evil entry"}),
            "content is not bytes": self.plan(modify={ASSET: "text"}),
            "content is empty": self.plan(modify={ASSET: b""}),
        }
        for label, hook in cases.items():
            with self.subTest(label=label):
                self.reset()
                with mock.patch.object(self.pi, "repack", wraps=self.pi.repack) as repack:
                    self.assertTrue(self.pi.install(extra_modify=hook))
                modify = repack.call_args.args[1]
                self.assertEqual(set(modify), {entry}, "只有入口改写进入重打包")
                self.assertIn(self.pi.INJECT_LINE.encode(), modify[entry])
                self.assertEqual(self.packed(ASSET), ASSET_BYTES)
                self.assertIn(self.pi.INJECT_LINE.encode(), self.entry())

    def test_extra_modify_not_consulted_on_early_return_or_reuse(self):
        forbidden = mock.Mock(side_effect=AssertionError("must not plan"))
        self.pi.prepare_tmp({"/" + self.pi.ENTRY: self.entry() + self.pi.INJECT_LINE.encode()})
        with mock.patch.object(self.pi, "repack", side_effect=AssertionError("must not repack")):
            self.assertTrue(self.pi.install(extra_modify=forbidden))   # 复用磁盘上的待替换包
        forbidden.assert_not_called()
        self.assertTrue(self.pi.install())                             # 落盘后再次安装
        with mock.patch.object(self.pi, "repack", side_effect=AssertionError("must not repack")):
            self.assertTrue(self.pi.install(extra_modify=forbidden))   # 已安装早退
        forbidden.assert_not_called()

    def test_extra_modify_skips_unpacked_paths(self):
        self.reset(files={"out/main/index.js": b"console.log('official v1');", "package.json": b'{"name":"x"}'},
                   unpacked=True)
        with mock.patch.object(self.pi, "repack", wraps=self.pi.repack) as repack:
            self.assertTrue(self.pi.install(extra_modify=self.plan(modify={"/package.json": b"{}"})))
        self.assertEqual(set(repack.call_args.args[1]), {"/" + self.pi.ENTRY})

    def test_merged_package_becomes_pending_while_the_client_holds_the_archive(self):
        real_replace = os.replace

        def locked(src, dst):
            if Path(dst) == self.asar:
                raise PermissionError(13, "The process cannot access the file")
            return real_replace(src, dst)
        with mock.patch.object(self.pi, "client_running", return_value=True), \
                mock.patch.object(self.pi.os, "replace", side_effect=locked), \
                mock.patch.object(self.pi, "repack", wraps=self.pi.repack) as repack:
            self.assertFalse(self.pi.install(extra_modify=self.plan()))
        self.assertEqual(repack.call_count, 1)
        meta = self.pi.pending_tmp("install")
        self.assertEqual(self.packed(ASSET, self.pi.TMP), b"bridge bytes")
        self.assertIn(self.pi.INJECT_LINE.encode(), self.pi.entry_bytes_of(self.pi.TMP))
        self.assertTrue(meta["validated"])
        # 客户端退出后收尾：监控所在的另一进程完整验包，一次替换同时落下 loader 与桥
        self.assertTrue(self.pi.install(finalize=True))
        self.assertEqual(self.packed(ASSET), b"bridge bytes")
        self.assertIn(self.pi.INJECT_LINE.encode(), self.entry())
        self.assertFalse(self.pi.TMP.exists())


if __name__ == "__main__":
    unittest.main()
