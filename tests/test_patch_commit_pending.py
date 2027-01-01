# -*- coding: utf-8 -*-
"""_commit_patch_stage 的 pending 语义（rollback.md：Windows 错误 5/32 可进入 pending，
不能报告已生效）。既有 test_mobile_relay_install.py 已钉住 PermissionError 主路径与
双失败回滚；本文件补齐 Windows 共享冲突错误码的桩分支——在 macOS 上以带 winerror
的普通 OSError（非 PermissionError 子类）模拟 WinError 5/32，验证：
- 返回/上报一律是 pending（绝不 patched/present）；
- 重启意图停留在 pending-install 且无 publishedAt（不确认发布）；
- 二次 supplement 让位于既有 pending（不覆盖、不重复发布）。"""
import contextlib
import errno
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from tests.helpers.py_test_support import load_module, make_asar  # noqa: E402

BODY = b"function attach(){let Q=1,Ce=2;return Q+Ce;}"
ENTRY = "out/main/index.js"
STASH_ANCHOR = b"relayProtocol=Ce,Q.disposeBridge"
UPLINK_ANCHOR = b"Q.disposeBridge=()=>{Nr.dispose()},h.status=\"active\""
# 与 test_mobile_relay_patch 同构的合成锚点（supplement 的 relay 链要能规划出 modify）。
SYNTHETIC_BODY = (
    b'function attach(){let re=new MessagePortProtocol(p),Ce=vy({bridgeSessionId:Q.bridgeSessionId,'
    b'sendFrame:s(je=>rr(h,je))});return Q.hostEntryId=ie.entryId,Q.relayProtocol=Ce,'
    b'Q.disposeBridge=()=>{Nr.dispose()},h.status="active"}'
    b'let s=(f,n)=>f;let ye={},wD=()=>{},Ni=()=>{};'
    b'function Fg(h,y){let D=h.currentBridge;return!D||D.degraded?!1:'
    b'D.relayProtocol?.acceptPayload(y)??!1}'
    b'new X({onPayload:s(ve=>wD(ye,ve),"onPayload"),'
    b'onRawTransportPayload:s(ve=>Fg(ye,ve),"onRawTransportPayload")});'
    b'function other(){let Q=1,Ce=2;return Q+Ce;}'
)
HOST_TAIL = b"\n// unrelated host tail\n"


class FakeWinError(OSError):
    """WinError 32（ERROR_SHARING_VIOLATION）的桩：非 PermissionError 子类、带 winerror，
    走 _commit_patch_stage 的 `getattr(error, "winerror", None) in (5, 32)` 分支
    （Windows 真机上该错误码通常映射为 PermissionError，isinstance 分支已被
    test_mobile_relay_install.py:783 钉住；本桩覆盖 OR 条件的另一半）。"""

    def __init__(self):
        super().__init__(errno.EACCES, "fixture sharing violation")
        self.winerror = 32


class PatchCommitPendingTests(unittest.TestCase):
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        self.root = Path(tempfile.mkdtemp(prefix="patch-commit-pending ")).resolve()
        import shutil
        stack.callback(lambda: shutil.rmtree(self.root, ignore_errors=True))
        self.target = self.root / "client" / "resources" / "app.asar"
        self.runtime = self.root / "runtime"
        home = self.root / "home"
        home.mkdir()
        self.runtime.mkdir()
        (self.runtime / "inject-main.cjs").write_bytes(b"// fixture loader\n")
        (self.runtime / "config.json").write_bytes(b'{"lang":"en"}')
        stack.enter_context(mock.patch.dict(os.environ, {
            "HOME": str(home), "USERPROFILE": str(home), "ZCODE_ASAR": "",
            "ZUSAGE_NO_MONITOR": "1", "ZUSAGE_MONITOR_QUIET": "", "ZUSAGE_MONITOR_NO_WMI": "1",
        }))
        stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
        self.lock_module = load_module("commit_pending_runtime_lock", ROOT / "runtime_lock.py")
        stack.enter_context(mock.patch.dict(sys.modules, {"runtime_lock": self.lock_module}))
        self.pi = load_module("commit_pending_pi", ROOT / "patch_install.py")
        self.pi.set_target(self.target)
        self.pi.set_runtime(self.runtime)
        self.client_running = stack.enter_context(mock.patch.object(self.pi, "client_running", return_value=False))
        self.monitor_launch = stack.enter_context(mock.patch.object(self.pi, "launch_monitor", return_value=True))
        stack.enter_context(mock.patch.dict(sys.modules, {"patch_install": self.pi}))
        self.write_archive()

    def write_archive(self):
        # supplement 只修复「已注入 loader」的归档：条目必须带 INJECT_LINE（与
        # test_mobile_relay_install.write_archive(self.with_loader(...)) 同构）。
        make_asar(self.target, files={
            self.pi.ASSET: SYNTHETIC_BODY + HOST_TAIL + self.pi.INJECT_LINE.encode("utf-8"),
            "package.json": json.dumps({"name": "@zcode/desktop", "type": "module", "version": "9.9.9"}).encode("utf-8"),
        })

    def deny_replace_with_winerror(self, attempts):
        real_replace = os.replace

        def replace(source, destination):
            source, destination = Path(source), Path(destination)
            if destination == self.target:
                attempts.append(destination)
                raise FakeWinError()
            return real_replace(source, destination)

        return replace

    @property
    def marker(self):
        return self.runtime / ".plugin-restart-required"

    def assert_pending_install_intent(self):
        data = json.loads(self.marker.read_text(encoding="utf-8"))
        self.assertEqual(data.get("state"), "pending-install")
        self.assertNotIn("publishedAt", data)   # 不确认发布：pending 绝不携带「已生效」凭据

    def test_windows_share_conflict_stub_reports_pending_and_stages_waiting_package(self):
        attempts = []
        report = None
        with mock.patch.object(self.pi.os, "replace",
                               side_effect=self.deny_replace_with_winerror(attempts)):
            report = self.pi.supplement_patches()
        self.assertEqual([dest for dest in attempts], [self.target])   # 只试过目标直替一次
        # 上报一律 pending，绝不 patched/present——archive 与 relay 两条都不得谎报已生效。
        self.assertEqual(report["archive"]["status"], "pending")
        self.assertEqual(report["relay"]["status"], "pending")
        self.assertEqual(self.pi.pending_operation(), "install")
        self.assert_pending_install_intent()
        self.assertTrue(self.pi.TMP.is_file())   # 待收尾包已排定（等退出后由监控完成）
        self.monitor_launch.assert_called_once()

    def test_second_supplement_defers_behind_the_existing_pending_without_overwriting(self):
        with mock.patch.object(self.pi.os, "replace",
                               side_effect=self.deny_replace_with_winerror([])):
            self.pi.supplement_patches()
        staged = self.pi.TMP.read_bytes()
        with mock.patch.object(self.pi.os, "replace",
                               side_effect=self.deny_replace_with_winerror([])) as deny:
            second = self.pi.supplement_patches()
        deny.assert_not_called()   # 让位：不再尝试任何直替
        for key in ("archive", "relay"):
            self.assertEqual(second[key]["status"], "deferred")
            self.assertEqual(second[key].get("detail"), "existing pending operation")
        self.assertEqual(self.pi.TMP.read_bytes(), staged)   # 待收尾包原样保留
        self.assert_pending_install_intent()

    def test_replace_and_pending_publish_both_failing_reports_error_and_rolls_back_intent(self):
        # 直替与待收尾包发布都被拒（发布链持续失败）：必须报 skipped-error 并回滚意图，
        # 绝不能落成「看似成功」的状态（incidents.csv I20：外部写入状态不明时结束自动写入并报缺口）。
        previous = {"state": "installed", "asarPatch": True, "hashes": {"overlay.js": "old"}}
        self.marker.write_bytes(json.dumps(previous).encode("utf-8"))
        before_marker = self.marker.read_bytes()
        before_archive = self.target.read_bytes()

        def deny_both(source, destination):
            source, destination = Path(source), Path(destination)
            if destination in (self.target, self.pi.TMP):
                raise FakeWinError()
            return os.replace(source, destination)

        with mock.patch.object(self.pi.os, "replace", side_effect=deny_both):
            result = self.pi.supplement_patches()["relay"]
        self.assertEqual(result["status"], "skipped-error")
        self.assertEqual(self.marker.read_bytes(), before_marker)   # 旧意图原样保留
        self.assertEqual(self.target.read_bytes(), before_archive)
        self.assertFalse(self.pi.TMP.exists())
        self.assertFalse(self.pi.TMP_META.exists())


if __name__ == "__main__":
    unittest.main()
