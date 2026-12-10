# -*- coding: utf-8 -*-
"""issue #67：renderer 桥在受保护安装目录/客户端运行中的补装闭环。

复现两层根因并锁定新契约：
1) ensure_deployed 的就地 os.replace 被拒（权限不足/客户端占用）不再静默吞掉：
   返回 replace-failed 并保留完整 stage，交给调用方转存；
2) patch_install.publish_external_pending 把 stage 发布为 TMP+sidecar，
   finalize（客户端退出后）真正把桥落进 asar——issue 的端到端场景；
3) overlay_install 侧 pending / 权限不足要向 hook 输出可见提示，不再只写 stderr；
4) sudo_hint 在 Windows 打印可执行的管理员指引，而不是 unix 的 sudo 命令。
"""
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import renderer_bridge as bridge                     # noqa: E402
import test_renderer_bridge as rb                    # noqa: E402

INSTALLER_PATH = ROOT / "plugins" / "zcode-token-usage-statusbar" / "overlay_install.py"


def load_installer():
    spec = importlib.util.spec_from_file_location("bridge_pending_overlay_install", str(INSTALLER_PATH))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class BridgePendingTests(unittest.TestCase):
    """replace 被拒 → stage 保留 → publish_external_pending → finalize 落桥。"""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="bridge-pending-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.target = self.root / "app.asar"
        self.pin = mock.patch.object(bridge, "HOST_TARGETS",
                                     [rb.synthetic_target(bridge.NEWEST, rb.MINI)])
        self.pin.start()
        self.addCleanup(self.pin.stop)
        self.runtime = self.root / "runtime"
        self.runtime.mkdir()
        (self.runtime / "inject-main.cjs").write_text("// fixture", encoding="utf-8")
        spec = importlib.util.spec_from_file_location("bridge_pending_patch_install", str(ROOT / "patch_install.py"))
        self.pi = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.pi)
        self.pi.set_target(self.target)
        self.pi.set_runtime(self.runtime)
        env = mock.patch.dict(os.environ, {"HOME": str(self.root / "home"),
                                           "ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": ""})
        env.start()
        self.addCleanup(env.stop)
        syntax = mock.patch.object(self.pi, "syntax_check", return_value=True)
        syntax.start()
        self.addCleanup(syntax.stop)
        process = mock.patch.object(self.pi, "client_running", return_value=False)
        process.start()
        self.addCleanup(process.stop)
        # 桥补丁发生在 asar 已注入之后（run_hook 只在 injected/install ok 后补桥）：
        # 夹具带注入行主入口，self_check(expect=install) 才能通过；注入行必须指向
        # self.pi 的 runtime（self_check 按精确字节比对）
        rb.archive(self.target, extra={"/out/main/index.js":
                                       b"console.log('official v1');\n" +
                                       self.pi.INJECT_LINE.encode()})

    def replace_refused(self, stage, destination):
        # 只拒绝落到目标 asar 的发布（权限/占用场景）；其余 replace 正常执行
        if Path(destination) == self.target:
            raise OSError(5, "拒绝访问", str(destination))
        return self.real_replace(stage, destination)

    def test_replace_failure_returns_stage_and_pending_flow_deploys_bridge(self):
        before = self.target.read_bytes()
        self.real_replace = bridge.os.replace
        with mock.patch.object(bridge.os, "replace", side_effect=self.replace_refused):
            result = bridge.ensure_deployed(self.target)
        self.assertEqual(result["status"], "replace-failed")
        self.assertEqual(result["version"], bridge.HOST_VERSION)
        self.assertIn("拒绝访问", result["detail"])
        stage = Path(result["stage"])
        self.assertTrue(stage.is_file(), "stage 必须保留给调用方转存")
        self.assertIn("source", result)
        # asar 本体未被破坏；stage 是完整带桥包
        self.assertEqual(self.target.read_bytes(), before)
        self.assertIn(bridge.MARKER, rb.read(stage))
        # 转存为待替换包：sidecar 合法、来源指纹绑定当前 asar
        meta = self.pi.publish_external_pending(stage, source=result["source"])
        self.assertFalse(stage.exists(), "stage 已被消费")
        self.assertTrue(self.pi.TMP.is_file())
        self.assertEqual(self.pi.pending_tmp(operation="install"), meta)
        # 客户端退出后收尾：桥真正落进 asar（issue 的端到端场景）
        self.assertTrue(self.pi.finalize_tmp(operation="install"))
        self.assertFalse(self.pi.TMP.exists())
        self.assertIn(bridge.MARKER, rb.read(self.target))
        self.assertEqual(bridge.ensure_deployed(self.target)["status"], "present")

    def test_publish_refuses_when_asar_changed_and_cleans_stage(self):
        self.real_replace = bridge.os.replace
        with mock.patch.object(bridge.os, "replace", side_effect=self.replace_refused):
            result = bridge.ensure_deployed(self.target)
        stage = Path(result["stage"])
        # 官方升级重写了 asar：转存必须拒绝（防旧包覆盖新版），stage 被清理
        rb.archive(self.target, module=rb.MINI + b" ")
        with self.assertRaises(self.pi.PendingTmpError):
            self.pi.publish_external_pending(stage, source=result["source"])
        self.assertFalse(stage.exists())
        self.assertFalse(self.pi.TMP.exists())
        self.assertFalse(self.pi.TMP_META.exists())

    def test_overlay_uninstall_strips_loader_and_bridge_in_one_pending_package(self):
        # issue #860 端到端（插件链 /uninstall-overlay，客户端运行中）：卸载进入待收尾时豁免标记已写、
        # 收尾监控已拉起，待收尾包里 loader 与桥都不在；收尾后归档干干净净，不会留下桥。
        installer = load_installer()
        self.assertEqual(bridge.ensure_deployed(self.target)["status"], "patched")
        self.assertIn(bridge.MARKER, rb.read(self.target))
        # 客户端占用：只拒绝落到目标 asar 的替换。patch_install 持有的是解析后的路径（8.3 短写法的
        # 临时目录会被展开），比较前两边都 resolve，否则拒绝不命中、卸载当场成功。
        real_replace, target = os.replace, self.target.resolve()

        def locked(source, destination):
            if Path(destination).resolve() == target:
                raise OSError(5, "拒绝访问", str(destination))
            return real_replace(source, destination)
        with mock.patch.object(installer, "resolve_paths", return_value=(self.runtime, self.pi)), \
                mock.patch.object(installer, "sync_runtime"), \
                mock.patch.object(installer, "_sync_launchd_watcher"), \
                mock.patch.object(installer, "chown_runtime_to_user"), \
                mock.patch.object(installer, "_remove_main_gen"), \
                mock.patch.object(self.pi, "launch_monitor") as launch_monitor, \
                mock.patch.dict(os.environ, {"ZUSAGE_NO_MONITOR": ""}), \
                mock.patch.object(self.pi, "client_running", return_value=True), \
                mock.patch.object(self.pi.os, "replace", side_effect=locked), \
                mock.patch.object(sys, "argv", ["overlay_install.py", "remove"]), \
                contextlib.redirect_stdout(io.StringIO()) as stdout, self.assertRaises(SystemExit) as exit_code:
            installer.main()
        # 夹具默认设 ZUSAGE_NO_MONITOR=1 防止拉起真实监控；这里清掉它以走「拉起收尾监控」的常态分支
        # （launch_monitor 是替身），断言排定时确实尝试拉起监控
        self.assertEqual(exit_code.exception.code, installer.EXIT_PENDING)
        self.assertTrue((self.runtime / ".plugin-overlay-optout").exists(), "排定即写豁免标记")
        launch_monitor.assert_called_once()
        self.assertIn("已拉起收尾监控", stdout.getvalue())
        self.assertIn("无需重跑", stdout.getvalue())
        self.assertEqual(self.pi.pending_operation(), "remove")
        self.assertNotIn(self.pi.INJECT_LINE.encode(), self.pi.entry_bytes_of(self.pi.TMP))
        self.assertNotIn(bridge.MARKER, rb.read(self.pi.TMP), "待收尾包里没有桥")
        # 客户端完全退出后收尾：归档里 loader 与桥都不在，卸载链事后的独立剥离无事可做
        with mock.patch.object(self.pi, "client_running", return_value=False):
            self.assertTrue(self.pi.finalize_tmp(operation="remove"))
        self.assertIs(self.pi.injected_state(), False)
        self.assertNotIn(bridge.MARKER, rb.read(self.target))
        self.assertEqual(bridge.remove_deployed(self.target)["status"], "absent")

    def test_publish_refuses_pending_remove_inside_lock(self):
        # TOCTOU 防线（二审）：锁外快照漏读没关系，publish 拿锁后必须自己拒绝
        # 已成立的 remove pending，否则并发卸载会被自动补桥静默回滚
        self.real_replace = bridge.os.replace
        with mock.patch.object(bridge.os, "replace", side_effect=self.replace_refused):
            first = bridge.ensure_deployed(self.target)
        self.pi.publish_external_pending(Path(first["stage"]), source=first["source"])
        self.pi._cancel_pending_install()
        self.assertEqual(self.pi.pending_operation(), "cancelled")
        with mock.patch.object(bridge.os, "replace", side_effect=self.replace_refused):
            second = bridge.ensure_deployed(self.target)
        stage2 = Path(second["stage"])
        # 直接把 sidecar 标成 remove（模拟用户卸载排定 pending remove）
        meta = self.pi._load_tmp_metadata()
        meta["operation"] = "remove"
        self.pi._atomic_tmp_metadata(meta)
        with self.assertRaises(self.pi.PendingTmpError):
            self.pi.publish_external_pending(stage2, source=second["source"])
        self.assertEqual(self.pi.pending_operation(), "remove", "remove 意图未被覆盖")
        self.assertFalse(stage2.exists())
        stage2.unlink(missing_ok=True)

    def test_bridge_stage_without_injection_line_is_refused(self):
        # 主注入还在 pending（asar 尚无注入行）时，桥 stage 不含注入行——
        # self_check(expect=install) 防线必须拒绝，不能用无注入行的包覆盖主链
        plain = self.root / "plain.asar"
        rb.archive(plain, extra={"/out/main/index.js": b"console.log('official v1');\n"})
        before = plain.read_bytes()
        real_replace = bridge.os.replace

        def refuse_plain(stage, destination):
            if Path(destination) == plain:
                raise OSError(5, "拒绝访问", str(destination))
            return real_replace(stage, destination)

        with mock.patch.object(bridge.os, "replace", side_effect=refuse_plain):
            result = bridge.ensure_deployed(plain)
        self.assertEqual(result["status"], "replace-failed")
        self.pi.set_target(plain)
        with self.assertRaises(self.pi.PendingTmpError):
            self.pi.publish_external_pending(Path(result["stage"]), source=result["source"])
        self.assertEqual(plain.read_bytes(), before)

    def test_crashed_stage_leftovers_are_cleaned_on_next_ensure(self):
        orphan = self.root / ".zusage-bridge-deadbeef"
        orphan.write_bytes(b"stale")
        stale_time = os.stat(orphan).st_mtime - 3600
        os.utime(orphan, (stale_time, stale_time))
        fresh = self.root / ".zusage-bridge-justnow"
        fresh.write_bytes(b"fresh")   # 刚产生的 stage（并发移交窗口）不能被误删
        self.assertEqual(bridge.ensure_deployed(self.target)["status"], "patched")
        self.assertFalse(orphan.exists())
        self.assertTrue(fresh.exists())

    def test_permission_error_is_flagged_from_stage_build(self):
        # 权限场景 1（Program Files 只读 ACL）：stage 构建阶段就 PermissionError——
        # permission 标记的生产端必须钉住，否则 Windows 静默失效可原样回归
        before = self.target.read_bytes()
        with mock.patch.object(bridge.asar, "bounded_mkstemp",
                               side_effect=PermissionError(13, "Permission denied")):
            result = bridge.ensure_deployed(self.target)
        self.assertEqual(result["status"], "skipped-error")
        self.assertIs(result.get("permission"), True)
        self.assertEqual(self.target.read_bytes(), before)
        self.assertFalse(list(self.root.glob(".zusage-bridge-*")))

    def test_stage_denial_flags_permission_without_unbounded_retry(self):
        # issue #360 主症状：tempfile._mkstemp_inner 在 Windows 上吞掉 PermissionError
        # 换随机名重试——旧形态（3.13.12 及更早、3.12 全线、3.14.0-3.14.3）要求
        # os.access 报可写（看不见 ACL 恒报可写）、TMP_MAX 取 2^31-1 ≈ 无限挂起；
        # 新形态（3.13.13+ 与 3.14.4+）自限 20 次、不再挂起——受保护目录上
        # ensure_deployed 的 stage 创建在旧形态上挂到 SessionStart hook 被宿主 60s
        # 超时击杀。夹具在 POSIX 宿主复现该路径：chmod 555 目标目录 + 锁文件按既有
        # 文件预建（目录 555 不阻止打开既有文件）+ TMP_MAX 抬到 Windows 量级（本机
        # Python 3.13.13+ 自限 20，stdlib 自己就会退出，复现不了「无限」）+ 仅真实
        # mkstemp 调用窗口内把 os.name 翻成 "nt" 激活 stdlib 特判（finally 即还原，
        # 避免泄漏进 file_lock 的 nt 分支）；名字序列超过上限即判 stdlib 仍在无限
        # 换名。修复前 PermissionError 被 stdlib 吞掉、上限触发后以裸 AssertionError
        # 落进 except Exception（无 permission 标记，本用例红）；修复后 stage 创建
        # 单次快错并带 permission 标记。
        if os.name == "nt":
            self.skipTest("POSIX chmod 夹具在 Windows 上模拟不了受保护目录")
        if hasattr(os, "geteuid") and os.geteuid() == 0:
            self.skipTest("root 对只读目录仍可写，无法模拟权限拒绝")
        (self.root / "app.asar.zusage.lock").write_bytes(b"")
        before = self.target.read_bytes()
        calls = {"n": 0}
        real_next = tempfile._RandomNameSequence.__next__
        real_mkstemp = tempfile.mkstemp
        real_os_name = os.name

        def guarded_next(seq):
            calls["n"] += 1
            if calls["n"] > 64:
                raise AssertionError("ensure_deployed stage retried unboundedly (issue #360 hang)")
            return real_next(seq)

        def nt_mkstemp(*args, **kwargs):
            os.name = "nt"
            try:
                return real_mkstemp(*args, **kwargs)
            finally:
                os.name = real_os_name

        os.chmod(self.root, 0o555)
        self.addCleanup(os.chmod, self.root, 0o755)
        with mock.patch.object(tempfile, "TMP_MAX", 2 ** 31 - 1), \
                mock.patch.object(tempfile._RandomNameSequence, "__next__", guarded_next), \
                mock.patch.object(tempfile, "mkstemp", nt_mkstemp):
            result = bridge.ensure_deployed(self.target)
        self.assertEqual(result["status"], "skipped-error")
        self.assertIs(result.get("permission"), True)
        self.assertEqual(self.target.read_bytes(), before)
        self.assertEqual(calls["n"], 0)   # 快错原语不消耗 stdlib 名字序列

    def test_remove_stage_denial_is_reported_without_retry_loop(self):
        # 卸载链对称：remove_deployed 的 stage 创建被拒时同样单次快错报告，
        # 绝不进入 stdlib 的 Windows 换名重试（issue #360 同机制）。
        self.assertEqual(bridge.ensure_deployed(self.target)["status"], "patched")
        with mock.patch.object(bridge.asar, "bounded_mkstemp",
                               side_effect=PermissionError(13, "Permission denied")):
            result = bridge.remove_deployed(self.target)
        self.assertEqual(result["status"], "skipped-error")
        self.assertEqual(bridge.ensure_deployed(self.target)["status"], "present")

    def _two_stages_over_valid_pending(self):
        """第一轮 publish 成 valid pending，第二轮 ensure 再产一个 stage（asar 仍缺桥）。"""
        self.real_replace = bridge.os.replace
        with mock.patch.object(bridge.os, "replace", side_effect=self.replace_refused):
            first = bridge.ensure_deployed(self.target)
        self.pi.publish_external_pending(Path(first["stage"]), source=first["source"])
        with mock.patch.object(bridge.os, "replace", side_effect=self.replace_refused):
            second = bridge.ensure_deployed(self.target)
        return self.pi.pending_tmp(operation="install"), Path(second["stage"])

    def _fresh_stage_without_previous(self):
        """桥链 replace 被拒产出的 stage（当前无任何 pending）。"""
        self.real_replace = bridge.os.replace
        with mock.patch.object(bridge.os, "replace", side_effect=self.replace_refused):
            result = bridge.ensure_deployed(self.target)
        return Path(result["stage"]), result["source"]

    def _asar_stamp_failing_on(self, nth):
        """_same_stamp 对目标 asar 的第 nth 次调用抛 PendingTmpError（ValueError 子类）。
        _checked_tmp_metadata 先调两次；_publish_pending 里 rename 前是第 3 次、rename 后是第 4 次。"""
        real_same = self.pi._same_stamp
        calls = []

        def same_stamp(path, fingerprint):
            real_same(path, fingerprint)
            if Path(path).resolve() == self.target.resolve():
                calls.append(1)
                if len(calls) == nth:
                    raise self.pi.PendingTmpError("asar replaced during publication")
        return mock.patch.object(self.pi, "_same_stamp", side_effect=same_stamp)

    def test_publish_hard_interrupt_rolls_back_like_any_other_failure(self):
        # 键盘中断/退出与普通异常同待遇（复盘二轮：此前 BaseException 留 journal「作崩溃恢复
        # 凭证」，但代码里没有消费它的恢复链，留下的只是让手机补丁链永久 deferred 的残留）。
        # rename 前被中断且原先有 pending：sidecar 还原、旧包原样可用。
        first_tmp, stage2 = self._two_stages_over_valid_pending()
        before_meta = self.pi.TMP_META.read_bytes()
        before_tmp = self.pi.TMP.read_bytes()
        real_replace = os.replace

        def interrupt_before_tmp(stage, destination):
            if Path(destination) == self.pi.TMP:
                raise KeyboardInterrupt("killed mid-publish")
            return real_replace(stage, destination)
        with mock.patch.object(self.pi.os, "replace", side_effect=interrupt_before_tmp):
            with self.assertRaises(KeyboardInterrupt):
                self.pi.publish_external_pending(stage2, source=None)
        self.assertFalse(stage2.exists())
        self.assertEqual(self.pi.TMP.read_bytes(), before_tmp, "旧待替换包未被触碰")
        self.assertEqual(self.pi.TMP_META.read_bytes(), before_meta, "journal 回滚为发布前的终版")
        self.assertEqual(self.pi.pending_operation(), "install")
        self.assertEqual(self.pi.pending_tmp(operation="install")["tmp"]["sha256"],
                         first_tmp["tmp"]["sha256"])

    def test_publish_signal_right_after_rename_retracts_new_package(self):
        # 信号落在 os.replace 返回之后：原先无 pending 时新包连同 journal 一并撤掉。回滚以盘上
        # TMP 的身份戳判断「是否已 rename」——按标志位判断在此会把新包留成无主 TMP。
        stage, source = self._fresh_stage_without_previous()
        real_replace = os.replace

        def replace_then_interrupt(src, dst):
            real_replace(src, dst)
            if Path(dst) == self.pi.TMP:
                raise KeyboardInterrupt("signal landed right after os.replace")
        with mock.patch.object(self.pi.os, "replace", side_effect=replace_then_interrupt):
            with self.assertRaises(KeyboardInterrupt):
                self.pi.publish_external_pending(stage, source=source)
        self.assertFalse(self.pi.TMP.exists(), "新包已撤")
        self.assertFalse(self.pi.TMP_META.exists(), "journal 已撤")
        self.assertIsNone(self.pi.pending_operation())

    def test_publish_source_change_after_rename_retracts_new_package(self):
        # rename 后来源 asar 被并发换掉（_same_stamp 抛 PendingTmpError）：原先无 pending 时新包
        # 与 journal 一并撤掉——不留基于旧 asar 构建的半发布包
        stage, source = self._fresh_stage_without_previous()
        with self._asar_stamp_failing_on(4):
            with self.assertRaises(self.pi.PendingTmpError):
                self.pi.publish_external_pending(stage, source=source)
        self.assertFalse(self.pi.TMP.exists())
        self.assertFalse(self.pi.TMP_META.exists())
        self.assertIsNone(self.pi.pending_operation())

    def test_publish_stamp_failure_before_rename_restores_previous(self):
        # rename 前来源 stamp 失效：有旧 pending 时 sidecar 还原、旧包不动
        first_tmp, stage2 = self._two_stages_over_valid_pending()
        before_meta = self.pi.TMP_META.read_bytes()
        before_tmp = self.pi.TMP.read_bytes()
        with self._asar_stamp_failing_on(3):
            with self.assertRaises(self.pi.PendingTmpError):
                self.pi.publish_external_pending(stage2, source=None)
        self.assertFalse(stage2.exists())
        self.assertEqual(self.pi.TMP.read_bytes(), before_tmp)
        self.assertEqual(self.pi.TMP_META.read_bytes(), before_meta)
        self.assertEqual(self.pi.pending_tmp(operation="install")["tmp"]["sha256"],
                         first_tmp["tmp"]["sha256"])

    def test_publish_tmp_fingerprint_failure_retracts_new_package(self):
        # rename 已落、给新包取指纹失败：新包与 journal 一并撤掉（此前该点失败只删 journal，
        # 新包留成无主 TMP，之后每次 publish 都抛 untrusted pending TMP）
        stage, source = self._fresh_stage_without_previous()
        real_fp = self.pi.source_fingerprint

        def fingerprint_tmp_fails(path):
            if Path(path) == self.pi.TMP:
                raise self.pi.PendingTmpError("tmp changed while hashing")
            return real_fp(path)
        with mock.patch.object(self.pi, "source_fingerprint", side_effect=fingerprint_tmp_fails):
            with self.assertRaises(self.pi.PendingTmpError):
                self.pi.publish_external_pending(stage, source=source)
        self.assertFalse(self.pi.TMP.exists())
        self.assertFalse(self.pi.TMP_META.exists())
        self.assertIsNone(self.pi.pending_operation())

    def test_publish_retraction_failure_keeps_claimable_journal(self):
        # rename 已落、新包撤不掉（杀软占住）：journal 保留为所有权凭证，下一次 publish 能认领重发
        stage, source = self._fresh_stage_without_previous()
        real_unlink = Path.unlink

        def unlink_tmp_denied(self_path, *args, **kwargs):
            if self_path == self.pi.TMP:
                raise PermissionError(13, "antivirus", str(self_path))
            return real_unlink(self_path, *args, **kwargs)
        real_write = self.pi._atomic_tmp_metadata
        writes = []

        def journal_then_fail(meta):
            writes.append(meta["operation"])
            if len(writes) == 2:
                raise OSError(28, "No space left on device")   # 终版 sidecar 写失败
            return real_write(meta)
        with mock.patch.object(self.pi, "_atomic_tmp_metadata", side_effect=journal_then_fail):
            with mock.patch.object(Path, "unlink", unlink_tmp_denied):
                with self.assertRaises(OSError):
                    self.pi.publish_external_pending(stage, source=source)
        self.assertTrue(self.pi.TMP.is_file())
        journal = json.loads(self.pi.TMP_META.read_text(encoding="utf-8"))
        self.assertEqual(journal["operation"], "cancelled")
        self.assertIs(journal["publishing"], True)
        self.pi._owned_tmp_metadata()   # 不抛：认领链完好
        self.real_replace = bridge.os.replace
        with mock.patch.object(bridge.os, "replace", side_effect=self.replace_refused):
            again = bridge.ensure_deployed(self.target)
        self.pi.publish_external_pending(Path(again["stage"]), source=again["source"])
        self.assertEqual(self.pi.pending_operation(), "install")
        self.assertTrue(self.pi.finalize_tmp(operation="install"))

    def test_publish_rename_denied_restores_previous_pending(self):
        # 复盘 MAJOR：已有合法 TMP 时再次 publish，rename(stage→TMP) 被普通异常拒绝
        # （Windows 杀软占住刚写完的 stage）——journal 必须回滚成发布前的 sidecar，旧待
        # 替换包原样可用。此前留下 cancelled+publishing 残留：只读 sidecar 就让位的手机
        # 补丁链从此永久 deferred，提示「会自动完成」却无包可收尾。
        first_tmp, stage2 = self._two_stages_over_valid_pending()
        before_meta = self.pi.TMP_META.read_bytes()
        before_tmp = self.pi.TMP.read_bytes()
        real_replace = os.replace

        def deny_tmp(stage, destination):
            if Path(destination) == self.pi.TMP:
                raise PermissionError(13, "antivirus", str(destination))
            return real_replace(stage, destination)
        with mock.patch.object(self.pi.os, "replace", side_effect=deny_tmp):
            with self.assertRaises(PermissionError):
                self.pi.publish_external_pending(stage2, source=None)
        self.assertFalse(stage2.exists())
        self.assertEqual(self.pi.TMP.read_bytes(), before_tmp, "旧待替换包未被触碰")
        self.assertEqual(json.loads(self.pi.TMP_META.read_text(encoding="utf-8")),
                         json.loads(before_meta), "sidecar 回滚为发布前的终版，无 journal 残留")
        self.assertEqual(self.pi.pending_operation(), "install")
        self.assertEqual(self.pi.pending_tmp(operation="install")["tmp"]["sha256"],
                         first_tmp["tmp"]["sha256"])

    def test_publish_rename_denied_without_previous_leaves_no_residue(self):
        # 原先没有任何 pending：rename 被拒后不留 sidecar（否则 pending_operation 恒为
        # cancelled，让位链永久 deferred），占用解除后重发照常排定并收尾
        self.real_replace = bridge.os.replace
        with mock.patch.object(bridge.os, "replace", side_effect=self.replace_refused):
            result = bridge.ensure_deployed(self.target)
        stage = Path(result["stage"])
        real_replace = os.replace

        def deny_tmp(src, dst):
            if Path(dst) == self.pi.TMP:
                raise PermissionError(13, "antivirus", str(dst))
            return real_replace(src, dst)
        with mock.patch.object(self.pi.os, "replace", side_effect=deny_tmp):
            with self.assertRaises(PermissionError):
                self.pi.publish_external_pending(stage, source=result["source"])
        self.assertFalse(stage.exists())
        self.assertFalse(self.pi.TMP.exists())
        self.assertFalse(self.pi.TMP_META.exists())
        self.assertIsNone(self.pi.pending_operation())
        with mock.patch.object(bridge.os, "replace", side_effect=self.replace_refused):
            again = bridge.ensure_deployed(self.target)
        self.pi.publish_external_pending(Path(again["stage"]), source=again["source"])
        self.assertEqual(self.pi.pending_operation(), "install")
        self.assertTrue(self.pi.finalize_tmp(operation="install"))
        self.assertEqual(bridge.ensure_deployed(self.target)["status"], "present")

    def test_publish_final_sidecar_failure_retracts_new_package(self):
        # rename 已落、终版 sidecar 写入失败（磁盘满等普通异常）且原先无 pending：
        # 新包与 journal 一并撤掉——不留「TMP + cancelled/publishing」半发布（finalize
        # 抛 Busy、让位链永久 deferred），下次照常重建；包是可再生的派生物，无数据可丢
        self.real_replace = bridge.os.replace
        with mock.patch.object(bridge.os, "replace", side_effect=self.replace_refused):
            result = bridge.ensure_deployed(self.target)
        stage = Path(result["stage"])
        real_write = self.pi._atomic_tmp_metadata
        calls = []

        def write_then_fail(meta):
            calls.append(meta["operation"])
            if len(calls) == 2:
                raise OSError(28, "No space left on device")
            return real_write(meta)
        with mock.patch.object(self.pi, "_atomic_tmp_metadata", side_effect=write_then_fail):
            with self.assertRaises(OSError):
                self.pi.publish_external_pending(stage, source=result["source"])
        self.assertEqual(calls, ["cancelled", "install"], "journal 已写、终版写入被拒")
        self.assertFalse(self.pi.TMP.exists())
        self.assertFalse(self.pi.TMP_META.exists())
        self.assertIsNone(self.pi.pending_operation())
        with mock.patch.object(bridge.os, "replace", side_effect=self.replace_refused):
            again = bridge.ensure_deployed(self.target)
        self.pi.publish_external_pending(Path(again["stage"]), source=again["source"])
        self.assertEqual(self.pi.pending_operation(), "install")
        self.assertTrue(self.pi.finalize_tmp(operation="install"))

    def test_publish_final_sidecar_failure_over_previous_keeps_journal(self):
        # rename 已覆盖旧包、终版写入失败：旧包无从还原，不删不还原——journal（带
        # previous_tmp）保留为所有权凭证，下一次 publish 经 _owned_tmp_metadata 认领后重发
        _, stage2 = self._two_stages_over_valid_pending()
        real_write = self.pi._atomic_tmp_metadata
        calls = []

        def write_then_fail(meta):
            calls.append(meta["operation"])
            if len(calls) == 2:
                raise OSError(28, "No space left on device")
            return real_write(meta)
        with mock.patch.object(self.pi, "_atomic_tmp_metadata", side_effect=write_then_fail):
            with self.assertRaises(OSError):
                self.pi.publish_external_pending(stage2, source=None)
        self.assertTrue(self.pi.TMP.is_file())
        journal = json.loads(self.pi.TMP_META.read_text(encoding="utf-8"))
        self.assertEqual(journal["operation"], "cancelled")
        self.assertIs(journal["publishing"], True)
        self.assertIn("previous_tmp", journal)
        self.pi._owned_tmp_metadata()   # 不抛：认领链完好
        self.real_replace = bridge.os.replace
        with mock.patch.object(bridge.os, "replace", side_effect=self.replace_refused):
            third = bridge.ensure_deployed(self.target)
        self.pi.publish_external_pending(Path(third["stage"]), source=third["source"])
        self.assertEqual(self.pi.pending_operation(), "install")
        self.assertNotIn("publishing", self.pi._load_tmp_metadata())
        self.assertTrue(self.pi.finalize_tmp(operation="install"))


class OverlayBridgeNoticeTests(unittest.TestCase):
    """overlay_install.ensure_renderer_bridge / run_hook 的可见反馈。"""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="bridge-notice-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.installer = load_installer()
        self.runtime = self.root / "runtime"
        self.runtime.mkdir()
        self.plugin = self.root / "plugin"
        self.plugin.mkdir()
        for name in ("patch_install.py", "renderer_bridge.py", "restart_notice.py",
                     "install_monitor.py", "runtime_lock.py"):
            source = ROOT / "plugins" / "zcode-token-usage-statusbar" / name
            if source.exists():
                (self.plugin / name).write_bytes(source.read_bytes())
        notice_spec = importlib.util.spec_from_file_location(
            "bridge_pending_restart_notice", str(self.plugin / "restart_notice.py"))
        notice = importlib.util.module_from_spec(notice_spec)
        notice_spec.loader.exec_module(notice)
        for name, module in (("restart_notice", notice),):
            patcher = mock.patch.dict(sys.modules, {name: module})
            patcher.start()
            self.addCleanup(patcher.stop)
        patcher = mock.patch.object(self.installer, "PLUGIN_ROOT", self.plugin)
        patcher.start()
        self.addCleanup(patcher.stop)

    def pi_stub(self, writable=True):
        pi = mock.Mock()
        pi.ASAR = self.root / "app.asar"
        pi.RUNTIME = self.runtime
        pi.target_writable.return_value = writable
        return pi

    def ensure_quiet_env(self):
        return mock.patch.dict(os.environ, {"ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": ""})

    def test_replace_failed_becomes_pending_with_quiet_monitor(self):
        stage = self.root / "stage.asar"
        stage.write_bytes(b"bridged archive")
        result = {"status": "replace-failed", "version": "3.16.2",
                  "detail": "拒绝访问", "stage": str(stage), "source": {"sha256": "x"}}
        bridge_module = mock.Mock()
        bridge_module.ensure_deployed.return_value = result
        pi = self.pi_stub()
        pi.publish_external_pending.return_value = {"validated": True}
        with mock.patch.dict(sys.modules, {"renderer_bridge": bridge_module}), self.ensure_quiet_env():
            with contextlib.redirect_stderr(io.StringIO()):
                outcome = self.installer.ensure_renderer_bridge(pi, quiet_monitor=True)
        self.assertEqual(outcome["status"], "pending")
        pi.publish_external_pending.assert_called_once_with(stage, source=result["source"], operation="install")
        pi.launch_monitor.assert_called_once()
        # v360（issue #321）：夹具 stage 不是合法 asar → 入口指纹取不到 → 宁缺勿假不写
        # 标记（没有 installation 的 pending-install 标记 swap 后无法销账，红点会永远亮着）
        self.assertFalse((self.runtime / ".plugin-restart-required").exists())

    def test_pending_writes_restart_marker_with_installation_fingerprint(self):
        # v360（issue #321）：合法待收尾包 → pending 落定后写 .plugin-restart-required
        # （v172 取消会话文字后红点是 pending 唯一用户可见信号），installation 指纹与
        # 包入口字节一致；publish 先于标记（publish 失败不留下无主标记）。
        stage = self.root / "stage.asar"
        rb.archive(stage, extra={"/out/main/index.js": b"console.log('official v1');\n"})
        result = {"status": "replace-failed", "version": "3.16.2",
                  "detail": "拒绝访问", "stage": str(stage), "source": {"sha256": "x"}}
        bridge_module = mock.Mock()
        bridge_module.ensure_deployed.return_value = result
        pi = self.pi_stub()
        spec = importlib.util.spec_from_file_location(
            "bridge_marker_patch_install", str(ROOT / "patch_install.py"))
        real_pi = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(real_pi)
        pi.entry_bytes_of = real_pi.entry_bytes_of
        seen = {}

        def fake_publish(*args, **kwargs):
            seen["marker_at_publish"] = (self.runtime / ".plugin-restart-required").exists()
            return {"validated": True}
        pi.publish_external_pending.side_effect = fake_publish
        with mock.patch.dict(sys.modules, {"renderer_bridge": bridge_module}), \
                self.ensure_quiet_env():
            with contextlib.redirect_stderr(io.StringIO()):
                outcome = self.installer.ensure_renderer_bridge(pi, quiet_monitor=True)
        self.assertEqual(outcome["status"], "pending")
        self.assertIs(seen["marker_at_publish"], False)
        marker_path = self.runtime / ".plugin-restart-required"
        marker = json.loads(marker_path.read_text(encoding="utf-8"))
        self.assertEqual(marker["state"], "pending-install")
        self.assertEqual(marker["installation"],
                         {"asar": str(pi.ASAR.resolve()),
                          "entryHash": hashlib.sha256(real_pi.entry_bytes_of(stage)).hexdigest()})

    def test_pending_publish_failure_falls_back_to_skipped_error_and_cleans_stage(self):
        stage = self.root / "stage.asar"
        stage.write_bytes(b"bridged archive")
        bridge_module = mock.Mock()
        bridge_module.ensure_deployed.return_value = {"status": "replace-failed", "stage": str(stage)}
        pi = self.pi_stub()
        pi.publish_external_pending.side_effect = OSError("disk full")
        with mock.patch.dict(sys.modules, {"renderer_bridge": bridge_module}), \
                self.ensure_quiet_env(), contextlib.redirect_stderr(io.StringIO()):
            outcome = self.installer.ensure_renderer_bridge(pi, quiet_monitor=True)
        self.assertEqual(outcome["status"], "skipped-error")
        self.assertIn("pending publish failed", outcome["detail"])
        self.assertFalse(stage.exists())
        pi.launch_monitor.assert_not_called()

    def test_pending_publish_permission_error_keeps_flag(self):
        stage = self.root / "stage.asar"
        stage.write_bytes(b"bridged archive")
        bridge_module = mock.Mock()
        bridge_module.ensure_deployed.return_value = {"status": "replace-failed", "stage": str(stage)}
        pi = self.pi_stub()
        pi.publish_external_pending.side_effect = PermissionError(5, "拒绝访问")
        with mock.patch.dict(sys.modules, {"renderer_bridge": bridge_module}), \
                self.ensure_quiet_env(), contextlib.redirect_stderr(io.StringIO()):
            outcome = self.installer.ensure_renderer_bridge(pi, quiet_monitor=True)
        self.assertEqual(outcome["status"], "skipped-error")
        self.assertIs(outcome.get("permission"), True)
        self.assertFalse(stage.exists())
        self.assertIn("受保护目录", self.installer._bridge_notice({}, outcome, self.pi_stub(writable=False))["systemMessage"])

    def test_pending_remove_intent_wins_over_auto_bridge(self):
        stage = self.root / "stage.asar"
        stage.write_bytes(b"bridged archive")
        bridge_module = mock.Mock()
        bridge_module.ensure_deployed.return_value = {"status": "replace-failed", "stage": str(stage)}
        pi = self.pi_stub()
        pi.pending_operation.return_value = "remove"
        with mock.patch.dict(sys.modules, {"renderer_bridge": bridge_module}), \
                self.ensure_quiet_env(), contextlib.redirect_stderr(io.StringIO()):
            outcome = self.installer.ensure_renderer_bridge(pi, quiet_monitor=True)
        self.assertEqual(outcome["status"], "skipped-error")
        self.assertIn("卸载", outcome["detail"])
        self.assertFalse(stage.exists())
        pi.publish_external_pending.assert_not_called()
        pi.launch_monitor.assert_not_called()

    def test_quiet_monitor_env_contract_and_restore(self):
        stage = self.root / "stage.asar"
        stage.write_bytes(b"bridged archive")
        result = {"status": "replace-failed", "version": "3.16.2",
                  "detail": "拒绝访问", "stage": str(stage), "source": None}
        bridge_module = mock.Mock()
        bridge_module.ensure_deployed.return_value = result
        pi = self.pi_stub()
        seen = {}

        def launch(epoch):
            seen["quiet"] = os.environ.get("ZUSAGE_MONITOR_QUIET")
            seen["no_monitor"] = os.environ.get("ZUSAGE_NO_MONITOR")
        pi.launch_monitor.side_effect = launch
        pre = {name: os.environ.get(name) for name in ("ZUSAGE_MONITOR_QUIET", "ZUSAGE_NO_MONITOR")}
        with mock.patch.dict(os.environ, {"ZUSAGE_MONITOR_QUIET": "",
                                          "ZUSAGE_NO_MONITOR": ""}), \
                mock.patch.dict(sys.modules, {"renderer_bridge": bridge_module}):
            with contextlib.redirect_stderr(io.StringIO()):
                outcome = self.installer.ensure_renderer_bridge(pi, quiet_monitor=True)
        self.assertEqual(outcome["status"], "pending")
        self.assertEqual(seen, {"quiet": "1", "no_monitor": "1"})
        # 调用后进程环境必须还原进入前的值，不污染同 hook 里的后续逻辑
        self.assertEqual({name: os.environ.get(name) for name in pre}, pre)

    def hook_output(self, bridge_result, writable=True, injected=True):
        bridge_module = mock.Mock()
        bridge_module.ensure_deployed.return_value = bridge_result
        pi = self.pi_stub(writable=writable)
        with mock.patch.dict(sys.modules, {"renderer_bridge": bridge_module}), \
                mock.patch.object(self.installer, "resolve_paths", return_value=(self.runtime, pi)), \
                mock.patch.object(self.installer, "sync_runtime", return_value={"changed": []}), \
                mock.patch.object(self.installer, "injected_status", return_value=injected), \
                mock.patch.object(self.installer, "save_runtime_config"), \
                self.ensure_quiet_env():
            with contextlib.redirect_stdout(io.StringIO()) as stdout:
                outcome = self.installer.run_hook()
        return outcome, stdout.getvalue()

    def test_run_hook_reports_permission_but_not_pending_or_other_errors(self):
        # v172：桥 pending（客户端退出后监控自动收尾）本身不发会话文字；推送开关
        # 未开启（缺省）时 mobile 侧对 bridge pending 延后也静默（issue #455）。
        pending = {"status": "pending", "version": "3.16.2", "detail": ""}
        outcome, stdout = self.hook_output(pending)
        self.assertNotIn("systemMessage", outcome)
        self.assertEqual(stdout, "")
        # 开关开启时：mobile 侧对 bridge pending 延后提示等待收尾后自动补装（不给手动命令）
        config = self.runtime / "config.json"
        config.write_text('{"mobile_relay": {"enabled": true}}', encoding="utf-8")
        outcome, stdout = self.hook_output(pending)
        config.unlink()
        self.assertIn("/zusage-doctor", outcome["systemMessage"])
        self.assertEqual(stdout, "")
        # v258：SessionStart 自动链（quiet_hook=True）且注入行在位时，桥缺席/打不上
        # 静默放行——fiber 兜底 + 渲染端运行时合成桥接手，DB 轮询保底；受保护目录
        # 权限不再向会话注入提权打扰（stderr 诊断行仍在）。
        denied = {"status": "skipped-error", "version": None,
                  "detail": "[WinError 5] 拒绝访问", "permission": True}
        outcome, stdout = self.hook_output(denied, writable=True)
        self.assertNotIn("systemMessage", outcome)
        self.assertEqual(stdout, "")
        unknown = {"status": "skipped-unknown", "version": "9.9.9", "detail": "unregistered asset"}
        outcome, stdout = self.hook_output(unknown)
        self.assertNotIn("systemMessage", outcome)
        self.assertEqual(stdout, "")
        # 无权限标记的普通失败仍走 stderr 静默（版本不识别等），不打扰用户
        plain = dict(denied); plain.pop("permission")
        outcome, stdout = self.hook_output(plain)
        self.assertNotIn("systemMessage", outcome)
        self.assertEqual(stdout, "")

    def test_bridge_permission_notice_kept_for_explicit_cli(self):
        # v258：静默降级只作用于 hook 自动链；显式安装（quiet_hook=False）保留 issue #67
        # 提权提示原文——权限不足按真实 PermissionError 标记判定（Windows 的 os.access
        # 看不见 ACL，target_writable() 恒 True 的 Program Files 场景也必须提示）。
        denied = {"status": "skipped-error", "version": None,
                  "detail": "[WinError 5] 拒绝访问", "permission": True}
        outcome = self.installer._bridge_notice({}, denied, self.pi_stub(writable=False))
        self.assertIn("管理员" if os.name == "nt" else "sudo", outcome["systemMessage"])
        self.assertIn(str(self.root / "app.asar"), outcome["systemMessage"])

    def test_permission_error_on_writable_dir_is_not_called_protected(self):
        # %LOCALAPPDATA%\\Programs\\ZCode 这类用户目录：写入探针通过，PermissionError 实为
        # 占用/杀毒拦截，不得谎称受保护目录并引导管理员提权。
        denied = {"status": "skipped-error", "version": None,
                  "detail": "[WinError 5] 拒绝访问", "permission": True}
        message = self.installer._bridge_notice({}, denied, self.pi_stub(writable=True))["systemMessage"]
        self.assertNotIn("受保护目录", message)
        self.assertNotIn("管理员", message)
        self.assertNotIn("sudo", message)
        self.assertIn("/install-overlay", message)

    def test_writable_probe_exception_stays_fail_closed(self):
        # 探针自身抛异常时判不出是否受保护：回到原有提权提示，不得误报"占用/拦截"。
        denied = {"status": "skipped-error", "version": None,
                  "detail": "[WinError 5] 拒绝访问", "permission": True}
        pi = self.pi_stub(writable=True)
        pi.target_writable.side_effect = RuntimeError("probe boom")
        message = self.installer._bridge_notice({}, denied, pi)["systemMessage"]
        self.assertIn("管理员" if os.name == "nt" else "sudo", message)

    def test_windows_permission_notice_uses_administrator_hint(self):
        denied = {"status": "skipped-error", "version": None,
                  "detail": "[WinError 5] 拒绝访问", "permission": True}
        # 直接单测 _bridge_notice：mock 全局 os.name 会让 pathlib 在非 Windows 上
        # 实例化 WindowsPath，无法走完整 run_hook
        with mock.patch.object(self.installer.os, "name", "nt"):
            outcome = self.installer._bridge_notice({}, denied, self.pi_stub(writable=False))
        self.assertIn("管理员", outcome["systemMessage"])
        self.assertIn("overlay_install.py", outcome["systemMessage"])
        self.assertNotIn("sudo", outcome["systemMessage"])

    def test_bridge_notice_never_overrides_primary_notice(self):
        # 桥只是增强：主链（自动安装失败的 _nudge 等）已有提示时不覆盖；
        # v172 起已注入分支无 session_notice 主链，此约束直接落在 _bridge_notice 语义上。
        pi = self.pi_stub()
        primary = {"suppressOutput": True, "systemMessage": "更重要的安装/重启提示",
                   "hookSpecificOutput": {"hookEventName": "SessionStart",
                                          "additionalContext": "primary"}}
        outcome = self.installer._bridge_notice(primary, {"status": "pending"}, pi)
        self.assertEqual(outcome["systemMessage"], "更重要的安装/重启提示")
        denied = {"status": "skipped-error", "version": None, "detail": "denied", "permission": True}
        self.assertEqual(self.installer._bridge_notice(primary, denied, pi)["systemMessage"],
                         "更重要的安装/重启提示")


class PendingInstallWaitingTests(unittest.TestCase):
    """issue #130：受保护目录（目标不可写）上 hook 既无法收尾也无法重建收尾监控，
    「完全退出后会自动完成替换…无需重试安装」必须只在承诺可兑现时给出。"""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="pending-waiting-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.installer = load_installer()
        self.runtime = self.root / "runtime"
        self.runtime.mkdir()
        self.plugin = self.root / "plugin"
        self.plugin.mkdir()
        for name in ("patch_install.py", "renderer_bridge.py", "restart_notice.py",
                     "install_monitor.py", "runtime_lock.py"):
            source = ROOT / "plugins" / "zcode-token-usage-statusbar" / name
            if source.exists():
                (self.plugin / name).write_bytes(source.read_bytes())
        notice_spec = importlib.util.spec_from_file_location(
            "pending_waiting_restart_notice", str(self.plugin / "restart_notice.py"))
        notice = importlib.util.module_from_spec(notice_spec)
        notice_spec.loader.exec_module(notice)
        for patcher in (mock.patch.dict(sys.modules, {"restart_notice": notice}),
                        mock.patch.object(self.installer, "PLUGIN_ROOT", self.plugin),
                        mock.patch.dict(os.environ, {"ZUSAGE_PLUGIN_RUNTIME": str(self.runtime)})):
            patcher.start()
            self.addCleanup(patcher.stop)

    def pi_stub(self, writable=True):
        pi = mock.Mock()
        pi.ASAR = self.root / "app.asar"
        pi.pending_tmp.return_value = {"operation": "install"}
        pi._target_lock.return_value = contextlib.nullcontext()
        pi.client_running.return_value = True
        pi.target_writable.return_value = writable
        return pi

    def test_writable_target_keeps_waiting_promise(self):
        # 可写目标：hook 每次 SessionStart 都能重建收尾监控，承诺成立（issue #120 原语义）。
        self.assertIs(self.installer._pending_install_waiting(self.pi_stub()), True)

    def test_unwritable_target_revokes_waiting_promise(self):
        # 受保护目录：hook 无提权收不了尾，提权 monitor 若已退出则无人收尾；
        # 返回 False 引导提权重跑（恒 True 是 issue #130 的假承诺）。
        self.assertIs(self.installer._pending_install_waiting(self.pi_stub(writable=False)), False)

    def test_client_not_running_or_invalid_pending_stays_unasserted(self):
        # 客户端不在跑时收尾可能已自行完成、pending 失效时无从判断——都不给承诺
        # 也不引导提权，回落到原有「请重试」提示。
        pi = self.pi_stub()
        pi.client_running.return_value = False
        self.assertIsNone(self.installer._pending_install_waiting(pi))
        pi = self.pi_stub()
        pi.pending_tmp.side_effect = ValueError("untrusted pending")
        self.assertIsNone(self.installer._pending_install_waiting(pi))

    def hook(self, writable):
        bridge_module = mock.Mock()
        bridge_module.ensure_deployed.return_value = {"status": "present"}
        pi = self.pi_stub(writable=writable)
        with mock.patch.dict(sys.modules, {"renderer_bridge": bridge_module}), \
                mock.patch.object(self.installer, "resolve_paths", return_value=(self.runtime, pi)), \
                mock.patch.object(self.installer, "sync_runtime", return_value={"changed": []}), \
                mock.patch.object(self.installer, "injected_status", return_value=False), \
                mock.patch.object(self.installer, "save_runtime_config"), \
                mock.patch.object(self.installer, "_install_overlay", return_value=False), \
                mock.patch.dict(os.environ, {"ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": ""}):
            with contextlib.redirect_stdout(io.StringIO()) as stdout, \
                    contextlib.redirect_stderr(io.StringIO()):
                outcome = self.installer.run_hook()
        self.assertEqual(stdout.getvalue(), "")
        return outcome

    def test_pending_hint_keeps_no_retry_promise_on_writable_target(self):
        outcome = self.hook(writable=True)
        self.assertIn("无需重试安装", outcome["systemMessage"])

    def test_pending_hint_on_protected_target_demands_elevated_rerun(self):
        outcome = self.hook(writable=False)
        message = outcome["systemMessage"]
        self.assertNotIn("无需重试安装", message)
        self.assertIn("管理员" if os.name == "nt" else "sudo", message)
        self.assertIn("overlay_install.py", message)
        self.assertIn("install", message)


class RealHookChainTests(unittest.TestCase):
    """hook 路径 + 真实 patch_install/renderer_bridge 全链（BLOCKER 回归）：
    publish/syntax 检查的 [check] 输出不得污染 hook stdout。"""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="bridge-real-chain-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.target = self.root / "app.asar"
        self.runtime = self.root / "runtime"
        self.runtime.mkdir()
        (self.runtime / "inject-main.cjs").write_text("// fixture", encoding="utf-8")
        spec = importlib.util.spec_from_file_location("real_chain_patch_install", str(ROOT / "patch_install.py"))
        self.pi = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.pi)
        self.pi.set_target(self.target)
        self.pi.set_runtime(self.runtime)
        self.pin = mock.patch.object(bridge, "HOST_TARGETS",
                                     [rb.synthetic_target(bridge.NEWEST, rb.MINI)])
        self.pin.start()
        self.addCleanup(self.pin.stop)
        rb.archive(self.target, extra={"/out/main/index.js":
                                       b"console.log('official v1');\n" + self.pi.INJECT_LINE.encode()})
        self.installer = load_installer()
        notice_spec = importlib.util.spec_from_file_location(
            "real_chain_restart_notice", str(ROOT / "plugins" / "zcode-token-usage-statusbar" / "restart_notice.py"))
        notice = importlib.util.module_from_spec(notice_spec)
        notice_spec.loader.exec_module(notice)
        patcher = mock.patch.dict(sys.modules, {"restart_notice": notice})
        patcher.start()
        self.addCleanup(patcher.stop)
        patcher = mock.patch.object(self.installer, "PLUGIN_ROOT",
                                    ROOT / "plugins" / "zcode-token-usage-statusbar")
        patcher.start()
        self.addCleanup(patcher.stop)
        env = mock.patch.dict(os.environ, {"HOME": str(self.root / "home"),
                                           "ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": ""})
        env.start()
        self.addCleanup(env.stop)
        for name, patcher in (("syntax_check", mock.patch.object(self.pi, "syntax_check", return_value=True)),
                              ("launch_monitor", mock.patch.object(self.pi, "launch_monitor", return_value=None)),
                              ("client_running", mock.patch.object(self.pi, "client_running", return_value=False))):
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_hook_stdout_stays_pure_json_through_real_pending_chain(self):
        real_replace = bridge.os.replace
        # pi.ASAR 经 set_target resolve（macOS 上 /var→/private/var 符号链接会改写
        # 路径），拒绝判定必须与 resolve 后的目标比较
        refused_target = self.pi.ASAR

        def replace_refused(stage, destination):
            if Path(destination) == refused_target:
                raise PermissionError(13, "拒绝访问", str(destination), 32)
            return real_replace(stage, destination)

        with mock.patch.object(bridge.os, "replace", side_effect=replace_refused), \
                mock.patch.object(self.installer, "resolve_paths", return_value=(self.runtime, self.pi)), \
                mock.patch.object(self.installer, "sync_runtime", return_value={"changed": []}), \
                mock.patch.object(self.installer, "injected_status", return_value=True), \
                mock.patch.object(self.installer, "save_runtime_config"), \
                mock.patch.dict(sys.modules, {"plugin_auto_update": mock.Mock()}):
            stdout = io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(io.StringIO()):
                outcome = self.installer.run_hook()
        self.assertEqual(stdout.getvalue(), "", "hook stdout 只能是 hook JSON")
        # 夹具只有桥可补。归档排定由重启标记承载，hook 的会话输出保持静默。
        self.assertNotIn("systemMessage", outcome)
        self.assertTrue(self.pi.TMP.is_file())
        self.assertEqual(self.pi.pending_tmp(operation="install")["operation"], "install")
        self.pi.launch_monitor.assert_called_once()
        # v360（issue #321）：桥 pending 落定即写重启标记（红点唯一信号源），
        # installation 指纹与待收尾包入口字节一致——swap 时 publish_install 才能认领。
        marker_path = self.runtime / ".plugin-restart-required"
        self.assertTrue(marker_path.is_file(), "桥 pending 必须写 .plugin-restart-required")
        marker = json.loads(marker_path.read_text(encoding="utf-8"))
        self.assertEqual(marker["state"], "pending-install")
        self.assertEqual(marker["installation"]["asar"], str(self.pi.ASAR.resolve()))
        self.assertEqual(marker["installation"]["entryHash"],
                         hashlib.sha256(self.pi.entry_bytes_of(self.pi.TMP)).hexdigest())
        # 全生命周期：客户端退出收尾 swap → publishedAt 落账 → loader ack 销账（红点熄灭）
        self.assertTrue(self.pi.finalize_tmp(operation="install"))
        marker = json.loads(marker_path.read_text(encoding="utf-8"))
        self.assertIn("publishedAt", marker, "swap 后必须按标记记账 publishedAt")
        import runtime_lock
        ack = runtime_lock.ack_restart(self.runtime, {"_loadedAt": marker["publishedAt"] + 5000})
        self.assertEqual(ack, {"ok": True, "cleared": True})
        self.assertFalse(marker_path.exists())


class SudoHintWindowsTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="sudo-hint-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        spec = importlib.util.spec_from_file_location(
            "sudo_hint_patch_install", str(ROOT / "patch_install.py"))
        self.pi = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.pi)
        self.pi.set_target(self.root / "app.asar")
        self.pi._LANG = "en"

    def test_windows_hint_is_actionable_not_sudo(self):
        self.pi.IS_WIN = True
        # 插件目录形态：patch_install.py 旁边有 overlay_install.py
        (self.root / "overlay_install.py").write_text("# plugin installer", encoding="utf-8")
        output = io.StringIO()
        with mock.patch.object(self.pi, "__file__", str(self.root / "patch_install.py")), \
                contextlib.redirect_stdout(output):
            self.pi.sudo_hint("install")
        text = output.getvalue()
        self.assertNotIn("sudo env", text)   # 夹具路径本身可能含 "sudo"，按命令形状断言
        self.assertIn("administrator", text.lower())
        self.assertIn("overlay_install.py", text)
        self.assertIn("install", text)
        self.assertIn(f'"{sys.executable}"', text)   # 解释器用真实绝对路径，不裸 python

    def test_posix_hint_keeps_sudo_with_home_path(self):
        self.pi.IS_WIN = False
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            self.pi.sudo_hint("remove")
        text = output.getvalue()
        self.assertIn("sudo", text)
        self.assertIn("HOME=", text)
        self.assertIn("remove", text)

    def test_protected_dir_without_lock_file_reads_present_and_unknown_status(self):
        # 受保护目录上无既有 app.asar.zusage.lock（或锁文件归管理员/root 所有）时：
        # 1) 提权安装已打好桥后，普通会话 ensure_deployed 只读识别 present，不误报 skipped-error；
        # 2) 宿主升级到未登记版本且无法自动推导时，只读识别 skipped-unknown，保留兼容性提醒（issue #247）；
        # 3) 确实需要打补丁写入时，仍报 skipped-error + permission=True。
        if os.name == "nt":
            self.skipTest("POSIX chmod 夹具在 Windows 上模拟不了受保护目录")
        if hasattr(os, "geteuid") and os.geteuid() == 0:
            self.skipTest("root 对只读目录仍可写，无法模拟权限拒绝")
        protected = self.root / "protected"
        protected.mkdir()
        asar_path = protected / "app.asar"
        with mock.patch.object(bridge, "HOST_TARGETS",
                               [rb.synthetic_target(bridge.NEWEST, rb.MINI)]):
            rb.archive(asar_path)
            self.assertEqual(bridge.ensure_deployed(asar_path)["status"], "patched")
            (protected / "app.asar.zusage.lock").unlink(missing_ok=True)
            os.chmod(protected, 0o555)
            self.addCleanup(os.chmod, protected, 0o755)
            self.assertEqual(bridge.ensure_deployed(asar_path)["status"], "present")
            remove_denied = bridge.remove_deployed(asar_path)
            self.assertEqual(remove_denied["status"], "skipped-error")
            self.assertIs(remove_denied.get("permission"), True)
            os.chmod(protected, 0o755)
            rb.archive(asar_path)
            (protected / "app.asar.zusage.lock").unlink(missing_ok=True)
            os.chmod(protected, 0o555)
            denied = bridge.ensure_deployed(asar_path)
            self.assertEqual(denied["status"], "skipped-error")
            self.assertIs(denied.get("permission"), True)
            self.assertEqual(bridge.remove_deployed(asar_path)["status"], "absent")
            os.chmod(protected, 0o755)
            rb.archive(asar_path, version="9.9.9", module=b"console.log('unregistered');")
            (protected / "app.asar.zusage.lock").unlink(missing_ok=True)
            os.chmod(protected, 0o555)
            unknown = bridge.ensure_deployed(asar_path)
            self.assertEqual(unknown["status"], "skipped-unknown")
            self.assertEqual(unknown["version"], "9.9.9")
            self.assertEqual(bridge.remove_deployed(asar_path)["status"], "skipped-unknown")

    def test_lock_denied_with_failing_readonly_inspect_keeps_permission_flag(self):
        # 权限信号不被吞（issue #67 场景 1）。锁窗口改造后 ensure 的只读判定前移到
        # 锁外：判定自身 PermissionError（读拒/TCC/ACL）保留 permission 标记供提权
        # 指引；解析类失败（坏 asar）与权限无关，不得虚报。remove 链仍在锁内判定，
        # 锁拒绝 + 只读检查失败按原语义上抛保标记。
        import runtime_lock
        asar_path = self.root / "app.asar"
        with mock.patch.object(bridge, "_inspect_deploy",
                               side_effect=PermissionError(5, "read denied")):
            denied = bridge.ensure_deployed(asar_path)
        self.assertEqual(denied["status"], "skipped-error")
        self.assertIs(denied.get("permission"), True)
        with mock.patch.object(bridge, "_inspect_deploy",
                               side_effect=bridge.BridgeError("bad archive")):
            bad = bridge.ensure_deployed(asar_path)
        self.assertEqual(bad["status"], "skipped-error")
        self.assertNotIn("permission", bad)
        with mock.patch.object(runtime_lock, "file_lock",
                               side_effect=PermissionError(5, "lock denied")), \
                mock.patch.object(bridge, "_inspect_remove",
                                  side_effect=bridge.BridgeError("bad archive")):
            denied = bridge.remove_deployed(asar_path)
        self.assertEqual(denied["status"], "skipped-error")
        self.assertIs(denied.get("permission"), True)


if __name__ == "__main__":
    unittest.main()
