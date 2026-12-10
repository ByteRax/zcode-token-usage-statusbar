# -*- coding: utf-8 -*-
"""模块边界与功能开关契约（RaxBox Foundation P06，验收矩阵 F04/F05/F06 的可进程内锁定子集）。

F04 宿主专属能力不泄漏：WorkBuddy 帧不带 ZCode 专属字段（remote_targets 恒 []、
provider_fallback 恒空、scnet_estimate 恒 None、顶层/会话/今日键集无账号/asar/压缩/
移动端字段），且 WB 快照路径从不调用 ZCode 专属生产者；agent 启动策略层 WorkBuddy
恒 cdp 永不 asar（ZCode 才有 asar/逐问速率行/更新器）。
F05 provider/credential 分离：quota 链（src/quota 分片与拼接产物 quota-client.cjs）
的配置/凭据读取路径零写原语（唯一写点是自有的 quota-mcp-snapshots.json 观测快照）；
zusage.py 的 config.json 读取只读，损坏不重建。
F06 禁用零成本：.plugin-overlay-optout 下 SessionStart hook 不做 asar 注入工作
（零 install 调用、客户端归档字节不变、豁免标记原样保留）。

全部进程内 / 临时夹具：不读真实安装与数据，不写用户目录，不发网络，零产品代码改动。
"""
import contextlib
import importlib.util
import io
import json
import os
import re
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
# 直跑脚本形态（python3 tests/xxx.py）下 sys.path[0]=tests/：把仓库根放进 path，
# tests.helpers 与 zusage 的可选伴随模块（wb_usage/usage_stats/token_pricing）才与
# -m unittest / discover 形态同源。
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tests.helpers.py_test_support import load_module, make_asar  # noqa: E402

spec = importlib.util.spec_from_file_location("zusage_module_bounds", ROOT / "zusage.py")
zusage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(zusage)

PLUGIN = ROOT / "plugins" / "zcode-token-usage-statusbar"
HOOK = PLUGIN / "hooks" / "session-start.py"


def _now_ms():
    return int(time.time() * 1000)


class MinimalWorkBuddyFixture:
    """一份最小 WorkBuddy 库：一个进行中的会话 + 一条会话级用量（test_hosts_workbuddy 同款表结构）。"""

    def __init__(self, root):
        self.path = Path(root) / "workbuddy.db"
        now = _now_ms()
        con = sqlite3.connect(str(self.path))
        con.executescript(
            """
            create table sessions (
              id text primary key, cwd text, user_id text, title text, custom_title text, status text,
              created_at integer, updated_at integer, last_activity_at integer, deleted_at integer,
              is_playground integer default 0, is_background_automation integer,
              model text, context_window integer
            );
            create table session_usage (
              session_id text primary key, used integer not null, size integer not null,
              updated_at integer not null, credit_json text
            );
            """
        )
        con.execute(
            "insert into sessions (id, cwd, user_id, title, custom_title, status, created_at,"
            " updated_at, last_activity_at, deleted_at, is_playground, is_background_automation,"
            " model, context_window) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            ("wb-live-0001", "D:/work/alpha", "u1", "进行中的会话", None, "working",
             now - 3600_000, now - 60_000, now - 60_000, None, 0, None,
             "deepseek-v4.1-flash", 1000000),
        )
        con.execute(
            "insert into session_usage (session_id, used, size, updated_at, credit_json) values (?,?,?,?,?)",
            ("wb-live-0001", 83004, 1000000, now - 60_000, json.dumps({"01a1a635": 2.5})),
        )
        con.commit()
        con.close()


class WorkBuddyFrameLeakTests(unittest.TestCase):
    """F04：WorkBuddy 帧不带 ZCode 专属能力，也不触达 ZCode 专属生产者。"""

    def setUp(self):
        if zusage._wb_usage is None:
            self.skipTest("wb_usage 模块缺失")
        zusage.set_host(None)
        for name in ("ZUSAGE_HOST", "ZUSAGE_WORKBUDDY_DB", "WORKBUDDY_HOME", "ZUSAGE_AGENT"):
            if name in os.environ:
                saved = os.environ.pop(name)
                self.addCleanup(os.environ.__setitem__, name, saved)
        self.tmp = tempfile.TemporaryDirectory(prefix="zusage-module-bounds-")
        self.addCleanup(self.tmp.cleanup)
        self.fixture = MinimalWorkBuddyFixture(self.tmp.name)
        env = mock.patch.dict(os.environ, {"ZUSAGE_WORKBUDDY_DB": str(self.fixture.path),
                                           "WORKBUDDY_HOME": self.tmp.name})
        env.start()
        self.addCleanup(env.stop)
        host = mock.patch.object(zusage, "_HOST_OVERRIDE", "workbuddy")
        host.start()
        self.addCleanup(host.stop)
        cfg = mock.patch.object(zusage, "load_config", return_value={"context_window": 128000})
        cfg.start()
        self.addCleanup(cfg.stop)
        if zusage._pricing is not None:
            real_configure = zusage._pricing.configure
            pricing = mock.patch.object(
                zusage._pricing, "configure",
                lambda *a, **k: real_configure({}, config_dir=self.tmp.name))
            pricing.start()
            self.addCleanup(pricing.stop)

    def test_wb_frame_keys_carry_no_zcode_exclusive_fields(self):
        """WB 顶层帧键集逐键冻结：无账号/asar/压缩/补丁/移动端/远端目标真值字段。"""
        snap = zusage.snapshot()
        self.assertEqual(snap["host"], "workbuddy")
        top_keys = set(snap)
        expected = {"host", "caps", "local_error", "session", "last_turn", "last", "today",
                    "project", "remote_today", "remote_error", "remote_errors",
                    "remote_targets", "not_local", "provider_fallback", "scnet_estimate",
                    "db_path", "fx", "pricingRev", "remote_enabled", "known_sids", "context_window",
                    "context_auto", "code", "ctx_exc", "tools", "recent"}   # pricingRev=v643 价表修订戳（zusage.py 侧，两帧同构；specs/stat-inspector-3.md §5）
        self.assertEqual(top_keys, expected, "WB 顶层帧键集变化必须显式登记（Foundation §1 冻结）")
        # 对齐补齐值：远端目标恒空、套餐回退恒空串、SCNet 估算恒 None、远端链恒关
        self.assertEqual(snap["remote_targets"], [])
        self.assertEqual(snap["provider_fallback"], "")
        self.assertIsNone(snap["scnet_estimate"])
        self.assertIs(snap["remote_enabled"], False)
        # 三个承载面（顶层/会话/今日）都不出现 ZCode 专属能力键
        forbidden = ("account", "asar", "compact", "patch", "relay", "mobile", "engine",
                     "worktree", "sub_agent", "peak")
        surfaces = [("", snap), ("session", snap["session"]), ("today", snap["today"])]
        for prefix, surface in surfaces:
            for key in surface:
                for word in forbidden:
                    self.assertNotIn(word, key,
                                     "%s 键 %r 带 ZCode 专属语义片段 %r" % (prefix or "顶层", key, word))

    def test_wb_snapshot_never_invokes_zcode_only_producers(self):
        """ZCode 专属生产者被换成会炸的替身后 WB 快照照常产出——证明 WB 路径根本不触达。"""
        traps = {}
        for name in ("_provider_fallback", "_scnet_estimate", "_session_compactions_safe",
                     "_worktree_facts_safe", "_speed_history_safe", "_speed_days_safe",
                     "_peak_segment_safe", "_all_projects_usage_safe"):
            boom = mock.Mock(side_effect=AssertionError("WB 路径调用了 ZCode 专属生产者 " + name))
            patcher = mock.patch.object(zusage, name, boom)
            patcher.start()
            self.addCleanup(patcher.stop)
            traps[name] = boom
        snap = zusage.snapshot()
        self.assertEqual(snap["host"], "workbuddy")
        self.assertEqual(snap["session"]["sid"], "wb-live-0001")
        for name, boom in traps.items():
            boom.assert_not_called()

    def test_workbuddy_agent_strategy_never_uses_the_asar_chain(self):
        """承载宿主 UI/动作的能力两分：WorkBuddy 是 cdp 注入，没有 asar/逐问速率行/更新器。"""
        strategy = zusage.agent_strategy("workbuddy")
        self.assertEqual(strategy["overlay"], "cdp")
        self.assertIs(strategy["rate_line"], False)
        self.assertIs(strategy["updater"], False)
        self.assertIs(zusage.agent_strategy("cli")["overlay"], None)
        # 对照：asar 是 ZCode 专属承载（数据面支持 ZCode 不推导出在 WB 装 asar）
        self.assertEqual(zusage.agent_strategy("zcode")["overlay"], "asar")
        self.assertIs(zusage.agent_strategy("zcode")["rate_line"], True)
        # 生效模式：缺省与「显式 true」都落策略表默认值（仍是 cdp），配置显式 asar 才是用户覆盖
        self.assertEqual(zusage.overlay_mode(agent="workbuddy"), "cdp")
        self.assertEqual(zusage.overlay_mode(
            agent="workbuddy", cfg={"agents": {"workbuddy": {"overlay": True}}}), "cdp")
        # agent 判定：显式 env 与插件根 env 都指向 workbuddy，不误判回 zcode
        with mock.patch.dict(os.environ, {"ZUSAGE_AGENT": "workbuddy"}):
            self.assertEqual(zusage.detect_agent(), "workbuddy")
        with mock.patch.dict(os.environ, {"CODEBUDDY_PLUGIN_ROOT": "/tmp/codebuddy-plugin"}):
            self.assertEqual(zusage.detect_agent(), "workbuddy")


class QuotaChainConfigReadOnlyTests(unittest.TestCase):
    """F05：quota 链配置/凭据读取零写回；zusage 的 config.json 读取只读、损坏不重建。"""

    @staticmethod
    def _quota_sources():
        shards = sorted((ROOT / "src" / "quota").glob("*.cjs"))
        return shards + [ROOT / "quota-client.cjs"]

    # quota 链允许出现 fs 写原语的函数（都只写自有观测数据）：函数名 → 写点目标常量。
    # 写面新增必须先在此登记（v725 的 arcPersist 落盘环即例），未登记的写原语一律判红。
    WRITE_TARGETS = {
        "saveSnapshots": 'const QD_SNAPSHOT_FILE = "quota-mcp-snapshots.json";',
        # v725：自动核销记录环（排查用，仅事件种类/百分比/短说明）落盘 runtimeDir/arc-log.json
        "arcPersist": 'const arcLogPath = o.runtimeDir ? o.runtimeDir + "/arc-log.json" : "";',
    }

    @classmethod
    def _writer_spans(cls, src):
        """源码里出现的已登记写面函数及其函数体 [start, end) 区间（起点到下一个同层函数声明）。
        没有任何已登记写面的源码返回空字典。"""
        spans = {}
        for name in cls.WRITE_TARGETS:
            start = src.find("function %s(" % name)
            if start < 0:
                continue
            nxt = re.search(r"\n  function \w+\(", src[start + 10:])
            end = start + 10 + nxt.start() if nxt else len(src)
            spans[name] = (start, end)
        return spans

    def test_quota_chain_write_primitives_only_touch_the_own_snapshot_file(self):
        """静态锁：quota 链全部 fs 写原语都在已登记的写面函数内（saveSnapshots 自有观测快照、
        arcPersist 自动核销记录环），且目标文件常量不是 config.json / credentials.json /
        provider_config.json——凭据与配置读取链（00–04 分片与 05 的 auto-reset/credential 段）
        结构上不可能写回。"""
        WRITE_PRIMITIVES = ("fs.writeFileSync", "fs.writeSync", "fs.renameSync",
                            "fs.appendFile", "createWriteStream")
        sources_with_writes = []
        for path in self._quota_sources():
            src = path.read_text(encoding="utf-8")
            hits = [p for p in WRITE_PRIMITIVES if p in src]
            if not hits:
                continue
            sources_with_writes.append(path.name)
            writers = self._writer_spans(src)
            self.assertTrue(writers, "%s 有写原语但没有任何已登记的写面函数" % path.name)
            for name, (start, end) in writers.items():
                # 写点目标：自有观测数据文件，函数体内绝不出现配置或凭据文件名
                self.assertIn(self.WRITE_TARGETS[name], src, "%s 的 %s 写点目标常量缺失" % (path.name, name))
                body = src[start:end]
                for banned in ("config.json", "credentials.json", "provider_config.json",
                               "quota-secrets.json"):
                    self.assertNotIn(banned, body,
                                     "%s 的 %s 不得指向 %s" % (path.name, name, banned))
            # 每个写原语出现都必须落在某个已登记写面函数体内
            for primitive in hits:
                for m in re.finditer(re.escape(primitive), src):
                    self.assertTrue(any(start <= m.start() < end for start, end in writers.values()),
                                    "%s 的 %s 调用落在已登记写面之外" % (path.name, primitive))
        # 拼接产物与其分片源是同一份写面：恰好 quota-detail + scheduler 两个分片与它们的产物
        self.assertEqual(sources_with_writes,
                         ["05-quota-detail.cjs", "05-scheduler-and-exports.cjs", "quota-client.cjs"],
                         "quota 链出现新的写面时必须显式登记到本测试")

    def test_zusage_config_reads_are_read_only_and_corruption_is_not_rebuilt(self):
        """行为锁：load_config 只读不写——文件字节与 mtime 不变、目录零残留；损坏 JSON
        读取按缺省降级且不重建文件（Foundation §1「损坏不重建」）。"""
        tmp = tempfile.TemporaryDirectory(prefix="zusage-cfg-ro-")
        self.addCleanup(tmp.cleanup)
        cfg_path = Path(tmp.name) / "config.json"
        payload = {"context_window": 64000, "poll_ms": 4000, "unknown_future_key": {"a": 1}}
        cfg_path.write_text(json.dumps(payload), encoding="utf-8")
        before_bytes = cfg_path.read_bytes()
        before_stat = cfg_path.stat().st_mtime_ns
        with mock.patch.object(zusage, "CONFIG_PATH", cfg_path):
            cfg = zusage.load_config()
        self.assertEqual(cfg["context_window"], 64000)
        self.assertEqual(cfg["poll_ms"], 4000)
        self.assertEqual(cfg["unknown_future_key"], {"a": 1}, "未知键原样带出（不裁剪不吞并）")
        self.assertEqual(cfg_path.read_bytes(), before_bytes, "读取不改写文件")
        self.assertEqual(cfg_path.stat().st_mtime_ns, before_stat, "读取不碰 mtime")
        self.assertEqual([p.name for p in Path(tmp.name).iterdir()], ["config.json"],
                         "目录零临时残留")
        # 损坏配置：读取按缺省降级，文件保持原字节（不静默重建）
        broken = b"{not json at all"
        cfg_path.write_bytes(broken)
        with mock.patch.object(zusage, "CONFIG_PATH", cfg_path):
            cfg = zusage.load_config()
        self.assertEqual(cfg, {"context_window": 128000, "poll_ms": 2000})
        self.assertEqual(cfg_path.read_bytes(), broken, "损坏配置不被重建")


class OverlayOptoutZeroCostTests(unittest.TestCase):
    """F06：豁免标记在位时 SessionStart 不做 asar 注入工作（test_zero_patch_mode 同款夹具）。"""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="zusage-module-bounds-optout-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.home = self.root / "home"
        self.runtime = self.root / "runtime"      # 不带注入链文件
        self.asar = self.root / "client" / "resources" / "app.asar"
        self.home.mkdir()
        self.runtime.mkdir()
        self.asar.parent.mkdir(parents=True)
        environment = {"HOME": str(self.home), "USERPROFILE": str(self.home),
                       "PYTHONDONTWRITEBYTECODE": "1", "PYTHONUTF8": "1",
                       "PATH": os.environ.get("PATH", ""),
                       "ZUSAGE_PLUGIN_RUNTIME": str(self.runtime),
                       "ZUSAGE_PLUGIN_ASAR": str(self.asar),
                       "ZCODE_SESSION_ID": "sess_module_bounds"}
        if os.name == "nt":
            for name in ("SystemRoot", "TEMP", "TMP"):
                if name in os.environ:
                    environment[name] = os.environ[name]
        patcher = mock.patch.dict(os.environ, environment, clear=True)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.installer = load_module("module_bounds_installer", PLUGIN / "overlay_install.py")
        self.notice = load_module("module_bounds_restart_notice", PLUGIN / "restart_notice.py")
        self.pi = load_module("module_bounds_patch_install", PLUGIN / "patch_install.py")
        self.hook = load_module("module_bounds_session_start", HOOK)
        self.updater = mock.Mock(spec=["start_auto_update"])
        self.rate = mock.Mock(spec=["write_session_state"])
        modules = mock.patch.dict(sys.modules, {"overlay_install": self.installer,
                                                "restart_notice": self.notice,
                                                "plugin_auto_update": self.updater,
                                                "token_rate": self.rate})
        modules.start()
        self.addCleanup(modules.stop)
        self.patch(mock.patch.object(self.installer, "load_patch_install", return_value=self.pi))
        self.sync = self.patch(mock.patch.object(self.installer, "sync_runtime",
                                                 return_value={"changed": []}))
        self.install = self.patch(mock.patch.object(self.pi, "install", return_value=False))
        self.supplement = self.patch(mock.patch.object(self.pi, "supplement_patches", return_value={
            "archive": {"status": "present"}, "relay": {"status": "present"},
            "bridge": {"status": "present"}}))
        self.pi.set_runtime(self.runtime)
        self.pi.set_target(self.asar)
        self.optout = self.runtime / ".plugin-overlay-optout"
        self.optout.write_text("1", encoding="utf-8")
        make_asar(self.asar, entry=b"official;")
        self.asar_before = self.asar.read_bytes()

    def patch(self, patcher):
        result = patcher.start()
        self.addCleanup(patcher.stop)
        return result

    def invoke(self):
        stdout, stderr = io.StringIO(), io.StringIO()
        with mock.patch.object(sys, "stdin", io.StringIO('{"source": "startup"}')), \
                contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
            self.hook.main()
        return json.loads(stdout.getvalue()), stderr.getvalue()

    def test_optout_sessions_do_no_injection_work(self):
        """连续 10 次会话启动：零 install 调用、客户端归档字节不变、豁免标记原样保留。"""
        for session in range(10):
            output, errors = self.invoke()
            self.assertIsNot(output.get("continue"), False, "豁免不阻塞会话")
            self.assertEqual(errors, "", "豁免路径不往 stderr 写故障")
            if session == 0:
                # optout 走的是 Zero-Patch 提示分支（而不是任何安装分支）；
                # 后续静默会话的 LAST_DIAG 不再带 zeroPatch，这里只在首会话断言
                self.assertIs(self.installer.LAST_DIAG.get("zeroPatch"), True,
                              "首会话诊断记录 zeroPatch=True")
        self.install.assert_not_called()
        self.assertEqual(self.asar.read_bytes(), self.asar_before, "客户端归档字节不变（零注入工作）")
        self.assertEqual(self.optout.read_text(encoding="utf-8"), "1", "豁免标记原样保留")


if __name__ == "__main__":
    unittest.main()
