# -*- coding: utf-8 -*-
"""RaxBox Foundation Q01：依赖静态门禁 + 帧内层键集棘轮。

门 1：zusage.py registry 块（registry_host / registry_agents / registry_aliases /
registry_describe / _registry_agent_domains）函数体内无宿主实现 import、无凭据文件
读——AST 断言五函数体零 import 语句，Name/Call 集合不含 open/Path，函数源码无
quota/credentials 字样（按实现现状锁定：当前只依赖常量与 normalize/host_caps/
agent_strategy 派生）。
门 2：tests/hosts/fake_host.py 模板只依赖 zusage.registry_host（与 HOSTS 防呆）与
白名单标准库；不 import sqlite3 / quota / 凭据路径，不触 zusage 其它表面。
门 3（P06 升格项，棘轮）：wb 帧 today / session 内层键集精确冻结、zcode today
内层键集精确冻结（双向）——新增键必须显式登记本文件的字面量后才能合入。

全部合成夹具；env / Path.home / CONFIG_PATH / _day_start 钉死，不读开发机真实配置、
不触真实库与网络（隔离手法同 tests/test_cross_host_contract.py）。

运行：python3 -B -m unittest tests/test_dependency_gate.py
"""
import ast
import importlib.util
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent
# 直跑脚本形态（python3 tests/xxx.py）下 sys.path[0]=tests/：把仓库根放进 path，
# zusage 内部的可选 import（wb_usage/usage_stats/token_pricing）才与 -m unittest 同源。
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


zusage = load("dependency_gate_zusage", REPO / "zusage.py")

# ---------- 门 1 常量 ----------
# S02 增量：reader 注册缝 registry_register、内省
# registry_adapters 登记进同一纯度门——原五函数断言逐项保留（映射：集合扩两员，
# 既有五员约束不变；两者同为纯函数体，门 1 禁 import/open/Path/quota 语义照常适用）。
GATE1_FUNCS = ("registry_host", "registry_agents", "registry_aliases",
               "registry_describe", "_registry_agent_domains",
               "registry_register", "registry_adapters")
GATE1_FORBIDDEN_CALLS = {"open", "Path"}
GATE1_FORBIDDEN_WORDS = ("quota", "credentials")

# ---------- 门 2 常量（模板依赖白名单，按现状锁定；新增依赖须显式登记） ----------
GATE2_TEMPLATE = REPO / "tests" / "hosts" / "fake_host.py"
GATE2_ALLOWED_IMPORT_ROOTS = {"importlib", "pathlib"}
GATE2_FORBIDDEN_IMPORT_WORDS = ("sqlite3", "quota", "credential")
GATE2_ALLOWED_ZUSAGE_ATTRS = {"registry_host", "HOSTS"}

# ---------- 门 3 常量（P06 升格项：帧内层键集冻结字面量；新增键须显式登记） ----------
# wb today（zusage.py wb_snapshot 内联构造，无条件 21 键，本文件运行时实证）
# 双棘轮登记（R08AA MINOR-1）：本字面量与 tests/test_data_contract.py 的
# WB_TODAY_FREEZE_KEYS 为同一生产面的 fail-safe 双锁，新增键须两处同步登记。
WB_TODAY_KEYS = frozenset({
    "requests", "input", "output", "cache_read", "cache_write", "total", "reasoning",
    "retries", "started", "sessions", "new_sessions", "credits", "first_at", "last_at",
    "tool_calls", "tool_errors", "cost_usd", "cost_partial", "cost_unknown", "ctx_max",
    "models",
})
# wb session（_wb_row 正文统计分支：单会话带有效正文时 44 键；无正文行走
# _empty_snapshot+宿主覆盖分支，是另一形态，由 test_hosts_workbuddy/cross_host 锁值）
WB_SESSION_KEYS = frozenset({
    "sid", "host", "title", "active", "ctx", "context_window", "context_auto", "updated",
    "last_at", "started", "model", "cwd", "status", "credits", "credit_entries",
    "is_sub", "parent", "is_playground", "is_background", "last", "last_turn",
    "turns", "requests", "input", "output", "reasoning", "cache_read", "cache_write",
    "total", "tool_calls", "tool_errors", "retries", "avg_tps", "speed_segs",
    "speed_points", "cost_usd", "cost_partial", "cost_unknown", "cost_models", "models",
    "tools", "code", "ctx_exc", "sub",
})
# zcode today（snapshot() 内联构造；本夹具 _pricing 在场且今日有完成行 →
# cost_usd/models/provider_count 三个条件键都在场；v711 新增零 SQL 可选键 provider_count，
# 仅在存在空/NULL 供应商时另附 provider_unknown；无价表模块/无今日行时它们按实现省略）
ZCODE_TODAY_KEYS = frozenset({
    "requests", "input", "output", "cache_read", "total", "reasoning", "retries",
    "cache_write", "started", "last_at", "turns", "avg_duration_ms", "avg_ttft_ms",
    "avg_tps", "sessions", "duration_ms", "tool_calls", "cost_usd", "models",
    "provider_count",
    # v733（Issue #862 扩展）：今日主+子分区块（agentUsage.scope 显式登记，spec §11.3-ext）
    "agentUsage",
})

# 钉死的判定日（_day_start 打桩目标）：夹具时间戳全部落在这一天内，与墙钟无关
PINNED_DAY = datetime(2026, 6, 15)

# 隔离 env：任一存在都会把查询引到开发机真实数据源
_ISOLATED_ENV_KEYS = ("ZUSAGE_HOST", "ZUSAGE_WORKBUDDY_DB", "WORKBUDDY_HOME", "ZUSAGE_AGENT",
                      "ZCODE_SESSION_DB_PATH", "ZCODE_SESSION_DB", "ZCODE_DATA_BASE_DIR",
                      "CODEBUDDY_PLUGIN_ROOT", "ZCODE_PLUGIN_ROOT",
                      "ZCODE_DESKTOP_HOME_DIR", "ZUSAGE_REMOTE_CHILD")

UNPRICED_MODEL = "qq-gate3-unmatched-model"   # 内置价表未知名（setUp 自证 default 档）


def _module_functions(tree):
    return {node.name: node for node in tree.body if isinstance(node, ast.FunctionDef)}


def _names_and_calls(func_node):
    """函数体内的 Name 标识符与调用名（Name 调用取 id、方法调用取 attr）。"""
    names = set()
    for node in ast.walk(func_node):
        if isinstance(node, ast.Name):
            names.add(node.id)
        elif isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name):
                names.add(node.func.id)
            elif isinstance(node.func, ast.Attribute):
                names.add(node.func.attr)
    return names


def _imports(func_or_module_node):
    return [node for node in ast.walk(func_or_module_node)
            if isinstance(node, (ast.Import, ast.ImportFrom))]


class Gate1RegistryPurityTests(unittest.TestCase):
    """门 1：registry 块五函数体不 import 宿主实现、不读凭据文件（AST 静态断言）。"""

    def setUp(self):
        source = (REPO / "zusage.py").read_text(encoding="utf-8")
        self.source = source
        self.tree = ast.parse(source, "zusage.py")
        self.funcs = _module_functions(self.tree)

    def test_gate1_registry_block_registration_ratchet(self):
        """R08AA MINOR-2：registry 块内 registr* 命名的顶层函数集合恰等于 GATE1_FUNCS——
        新增函数必须显式登记进门 1 纯度检查（「增」也纳入棘轮）。"""
        registr_funcs = {node.name for node in self.tree.body
                         if isinstance(node, ast.FunctionDef)
                         and (node.name.startswith("registr") or node.name.startswith("_registry"))}
        self.assertEqual(registr_funcs, set(GATE1_FUNCS),
                         "registry 块出现新函数：请同步登记进 GATE1_FUNCS 纯度门")

    def test_gate1_registry_functions_exist(self):
        missing = [name for name in GATE1_FUNCS if name not in self.funcs]
        self.assertEqual(missing, [], "registry 块函数被改名/删除，门 1 失去对象")

    def test_gate1_no_host_impl_imports_or_credential_reads(self):
        for name in GATE1_FUNCS:
            with self.subTest(func=name):
                fn = self.funcs[name]
                imports = _imports(fn)
                self.assertEqual(imports, [],
                                 "%s 函数体内不得 import 宿主实现模块" % name)
                hit = _names_and_calls(fn) & GATE1_FORBIDDEN_CALLS
                self.assertEqual(hit, set(),
                                 "%s 函数体出现 open/Path 等文件读取调用：%s" % (name, sorted(hit)))
                segment = ast.get_source_segment(self.source, fn) or ""
                lowered = segment.lower()
                for word in GATE1_FORBIDDEN_WORDS:
                    self.assertNotIn(word, lowered,
                                     "%s 函数体出现凭据语义字样 %r" % (name, word))


class Gate2TemplateDependencyTests(unittest.TestCase):
    """门 2：fake_host 模板只依赖 zusage.registry_host（与 HOSTS 防呆）与白名单标准库。"""

    def setUp(self):
        self.source = GATE2_TEMPLATE.read_text(encoding="utf-8")
        self.tree = ast.parse(self.source, str(GATE2_TEMPLATE))

    def _import_modules(self):
        modules = []
        for node in ast.walk(self.tree):
            if isinstance(node, ast.Import):
                modules.extend(alias.name for alias in node.names)
            elif isinstance(node, ast.ImportFrom):
                modules.append(node.module or "")
        return modules

    def test_gate2_no_sqlite3_quota_or_credential_imports(self):
        modules = self._import_modules()
        for module in modules:
            lowered = module.lower()
            for word in GATE2_FORBIDDEN_IMPORT_WORDS:
                self.assertNotIn(word, lowered,
                                 "模板 import %r 落入门 2 禁区（%s）" % (module, word))

    def test_gate2_imports_stay_in_registered_allowlist(self):
        """棘轮：模板 import 根只允许白名单标准库；新依赖必须显式登记白名单。"""
        roots = {m.split(".")[0] for m in self._import_modules() if m}
        self.assertEqual(roots, GATE2_ALLOWED_IMPORT_ROOTS,
                         "模板 import 根漂移（只允许 importlib/pathlib，"
                         "新依赖须显式登记 GATE2_ALLOWED_IMPORT_ROOTS）")

    def test_gate2_no_dynamic_import_or_fileside_calls(self):
        names = set()
        attr_calls = set()
        for node in ast.walk(self.tree):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
                names.add(node.func.id)
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
                attr_calls.add(node.func.attr)
        self.assertNotIn("__import__", names, "模板不得动态 import")
        self.assertNotIn("open", names, "模板不得直接 open 文件（读 zusage 走 spec loader）")
        # R09M 第一轮：read_text 是 Attribute 调用不在 Name 黑名单的已声明边界——显式补钉
        for attr in ("read_text", "read_bytes", "write_text", "write_bytes"):
            self.assertNotIn(attr, attr_calls,
                             f"模板不得经 pathlib 属性调用 {attr}（文件面禁出）")

    def test_gate2_zusage_surface_is_registry_only(self):
        """模板对 zusage 的全部访问恰为 registry_host 与 HOSTS（防呆自校验面）。"""
        attrs = {node.attr for node in ast.walk(self.tree)
                 if isinstance(node, ast.Attribute)
                 and isinstance(node.value, ast.Name) and node.value.id == "zusage"}
        self.assertEqual(attrs, GATE2_ALLOWED_ZUSAGE_ATTRS,
                         "模板触达 zusage.registry 之外的表面（新表面须显式登记）")


# ---------- 门 4 常量（S07：事件归约器区域依赖棘轮） ----------
GATE4_CORE = REPO / "src" / "overlay" / "05-event-reducer-core.js"
GATE4_WIRE = REPO / "src" / "overlay" / "05-event-reducer-wire.js"
GATE4_FORBIDDEN_CORE = ("sqlite3", "localStorage", "document", "setTimeout",
                        "setInterval", "fetch", "XMLHttpRequest", "require(",
                        "import(", "requestAnimationFrame", "sendBeacon", "Worker")
GATE4_FORBIDDEN_WIRE = ("sqlite3", "document", "setTimeout", "setInterval",
                        "fetch", "XMLHttpRequest", "require(", "import(",
                        "requestAnimationFrame", "sendBeacon", "Worker")


class Gate4EventReducerDependencyTests(unittest.TestCase):
    """门 4：事件归约器区域依赖棘轮（S07 Q13）。core=纯逻辑（无存储/DOM/定时器/网络）；
    wire=只允许 localStorage（optIn 读取）与注入式订阅（store.subscribe），禁止
    sqlite/定时器/DOM 写/网络。负用例：assertNotIn 固有性质即变异必红（禁区词出现即红；R1 沙箱实证 core 注入 setTimeout / wire 注入 fetch 均红）。"""

    def _source(self, path):
        return path.read_text(encoding="utf-8")

    def test_gate4_core_forbidden_surfaces(self):
        core = self._source(GATE4_CORE)
        lowered = core.lower()
        for word in GATE4_FORBIDDEN_CORE:
            self.assertNotIn(word.lower(), lowered,
                             "归约器 core 出现禁区 %r（纯逻辑层不得触存储/DOM/定时器/网络）" % word)

    def test_gate4_wire_forbidden_surfaces(self):
        wire = self._source(GATE4_WIRE)
        lowered = wire.lower()
        for word in GATE4_FORBIDDEN_WIRE:
            self.assertNotIn(word.lower(), lowered,
                             "wire 出现禁区 %r（旁路层只允许注入订阅与 optIn 的 localStorage 读）" % word)
        self.assertIn("localStorage", wire, "wire 的 optIn 读取面应显式使用 localStorage")

    def test_gate4_top_level_single_iife(self):
        # 顶层零副作用结构棘轮：整文件恰为单个 IIFE 包裹（(function ... )(); 形态），
        # 除包裹外无其他顶层语句
        for path in (GATE4_CORE, GATE4_WIRE):
            src = self._source(path).strip()
            while src.startswith("/*"):   # 头注释块不参与结构判定
                src = src[src.index("*/", 2) + 2:].strip()
            self.assertTrue(src.startswith("(function"), "%s 顶层应以单 IIFE 开头" % path.name)
            self.assertTrue(src.endswith("})();"), "%s 顶层应以单 IIFE 结尾" % path.name)


class _Gate3Base(unittest.TestCase):
    """门 3 公共隔离层（test_cross_host_contract.BaseHostTestCase 同款手法）。"""

    def setUp(self):
        patcher = mock.patch.dict(os.environ, {}, clear=False)
        patcher.start()
        self.addCleanup(patcher.stop)
        for name in _ISOLATED_ENV_KEYS:
            if name in os.environ:
                saved = os.environ.pop(name)
                self.addCleanup(os.environ.__setitem__, name, saved)
        self.tmp = tempfile.TemporaryDirectory(prefix="zusage-dependency-gate-")
        self.addCleanup(self.tmp.cleanup)
        self.tmp_path = Path(self.tmp.name)
        home_patcher = mock.patch.object(zusage.Path, "home", return_value=self.tmp_path)
        home_patcher.start()
        self.addCleanup(home_patcher.stop)
        cfg_patcher = mock.patch.object(zusage, "CONFIG_PATH", self.tmp_path / "absent-config.json")
        cfg_patcher.start()
        self.addCleanup(cfg_patcher.stop)
        load_patcher = mock.patch.object(zusage, "load_config",
                                         return_value={"context_window": 128000})
        load_patcher.start()
        self.addCleanup(load_patcher.stop)
        self.addCleanup(zusage.set_host, None)
        lang_patcher = mock.patch.object(zusage, "_LANG", "zh")
        lang_patcher.start()
        self.addCleanup(lang_patcher.stop)
        agg_patcher = mock.patch.object(zusage, "_AGG_CACHE", {})
        agg_patcher.start()
        self.addCleanup(agg_patcher.stop)
        zusage._COVERS_CACHE.update(ts=0.0, set=frozenset(), rules=None, wm=None)
        self.addCleanup(lambda: zusage._COVERS_CACHE.update(ts=0.0, set=frozenset()))
        zusage._INCR_STATES.clear()
        self.addCleanup(zusage._INCR_STATES.clear)
        if zusage._wb_usage is not None:
            zusage._wb_usage.cache_clear()
        self.day_ms = zusage._epoch_ms(PINNED_DAY)
        day_patcher = mock.patch.object(zusage, "_day_start", return_value=PINNED_DAY)
        day_patcher.start()
        self.addCleanup(day_patcher.stop)
        if zusage._pricing is not None:
            real_configure = zusage._pricing.configure
            pricing = mock.patch.object(
                zusage._pricing, "configure",
                lambda *a, **k: real_configure({}, config_dir=self.tmp_path))
            pricing.start()
            self.addCleanup(pricing.stop)

    def _redirect_pricing_cache(self):
        if zusage._pricing is None:
            self.skipTest("token_pricing 模块缺失")

    # ---- WorkBuddy 夹具：一个今日 working 会话 + 一段带有效模型调用的正文 ----
    def build_wb_fixture(self):
        if zusage._wb_usage is None:
            self.skipTest("wb_usage 模块缺失")
        db_path = self.tmp_path / "workbuddy.db"
        t0 = self.day_ms + 3_600_000
        con = sqlite3.connect(str(db_path))
        con.executescript(
            """
            create table sessions (
              id text primary key, cwd text, user_id text, title text, custom_title text,
              status text, created_at integer, updated_at integer, last_activity_at integer,
              deleted_at integer, is_playground integer default 0,
              is_background_automation integer, model text, context_window integer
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
            ("wb-live", "D:/work/alpha", "u1", "门禁会话", None, "working",
             t0, t0 + 13000, t0 + 13000, None, 0, None, "deepseek-v4.1-flash", 1000000))
        con.execute(
            "insert into session_usage (session_id, used, size, updated_at, credit_json)"
            " values (?,?,?,?,?)",
            ("wb-live", 83004, 1000000, t0 + 13000, json.dumps({"01a1a635": 2.5})))
        con.commit()
        con.close()
        proj = self.tmp_path / "projects" / "d-work-alpha"
        proj.mkdir(parents=True)
        raw = {"prompt_tokens": 1000, "completion_tokens": 200, "total_tokens": 1200,
               "completion_tokens_details": {"reasoning_tokens": 10},
               "prompt_tokens_details": {"cached_tokens": 800}, "credit": 0.1}
        rows = [
            {"id": "m0", "type": "message", "role": "user", "timestamp": t0,
             "sessionId": "wb-live", "cwd": "D:/work/alpha"},
            {"id": "c1", "type": "function_call", "timestamp": t0 + 2000,
             "sessionId": "wb-live", "cwd": "D:/work/alpha",
             "providerData": {"conversationRequestId": "req-1", "stepSeq": 1,
                              "model": "deepseek-v4.1-flash", "rawUsage": raw}},
        ]
        (proj / "wb-live.jsonl").write_text(
            "\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n", encoding="utf-8")
        return db_path

    def wb_snapshot(self):
        db = self.build_wb_fixture()
        env = mock.patch.dict(os.environ, {"ZUSAGE_WORKBUDDY_DB": str(db),
                                           "WORKBUDDY_HOME": str(self.tmp_path)})
        env.start()
        self.addCleanup(env.stop)
        host = mock.patch.object(zusage, "_HOST_OVERRIDE", "workbuddy")
        host.start()
        self.addCleanup(host.stop)
        return zusage.snapshot()

    # ---- ZCode 夹具：今日一个完成 main_turn 行（未定价模型） ----
    def zcode_snapshot(self):
        self._redirect_pricing_cache()
        tier = zusage._pricing.lookup_full(UNPRICED_MODEL, "account:gate3")[2]
        self.assertEqual(tier, "default",
                         "内置价表漂移：门 3 夹具模型不再未定价，请换名而非改断言")
        db = self.tmp_path / "zcode-fixture.sqlite"
        con = sqlite3.connect(str(db))
        con.executescript(
            """
            create table session (id text primary key, title text, parent_id text,
              time_created integer, summary_additions integer, summary_deletions integer,
              summary_files integer, project_id text, directory text);
            create table model_usage (id text primary key, session_id text, turn_id text,
              query_source text, agent text, provider_id text, model_id text, status text,
              started_at integer, first_token_at integer, completed_at integer,
              duration_ms integer, time_to_first_token_ms integer, input_tokens integer,
              output_tokens integer, reasoning_tokens integer, cache_read_input_tokens integer,
              cache_creation_input_tokens integer, computed_total_tokens integer,
              tool_call_count integer, retry_count integer, context_exceeded integer);
            create table turn_usage (session_id text, turn_id text, status text,
              model_request_count integer, model_retry_count integer, tool_call_count integer,
              tool_error_count integer, input_tokens integer, output_tokens integer,
              reasoning_tokens integer, cache_read_input_tokens integer,
              cache_creation_input_tokens integer, computed_total_tokens integer,
              duration_ms integer, time_to_first_token_ms integer);
            create table tool_usage (session_id text, tool_name text, status text,
              duration_ms integer);
            """
        )
        con.execute("insert into session (id, title, time_created, directory) values (?,?,?,?)",
                    ("s", "门禁会话", self.day_ms + 1000, "/w/alpha"))
        base = self.day_ms + 3_600_000
        con.execute(
            "insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            ("r1", "s", "t1", "main_turn", "", "account:gate3", UNPRICED_MODEL, "completed",
             base, base + 2000, base + 7000, 5000, 5000, 10, 1000, 0, 0, 0, 1010, 1, 0, 0))
        con.commit()
        con.close()
        db_patcher = mock.patch.object(zusage, "DB_PATH", db)
        db_patcher.start()
        self.addCleanup(db_patcher.stop)
        host = mock.patch.object(zusage, "_HOST_OVERRIDE", "zcode")
        host.start()
        self.addCleanup(host.stop)
        remote = mock.patch.object(zusage, "_remote_setup", return_value=None)
        remote.start()
        self.addCleanup(remote.stop)
        return zusage.snapshot(force_sid="s")


class Gate3FrameRatchetTests(_Gate3Base):
    """门 3（P06 升格项）：wb today/session 与 zcode today 内层键集精确冻结。

    这是棘轮不是规范：字面量=当前实现键集；任何新增/删除键都必须先改这里显式
    登记（写明引入版本与消费方），再合产品代码。P06 已锁 WB 顶层帧
    （tests/test_module_bounds.py），本门把冻结下沉到内层承载面。"""

    def test_gate3_wb_today_inner_keys_exact_freeze(self):
        snap = self.wb_snapshot()
        self.assertEqual(snap["host"], "workbuddy")
        self.assertEqual(set(snap["today"]), WB_TODAY_KEYS,
                         "wb today 内层键集漂移：新增键须显式登记 WB_TODAY_KEYS（门 3 棘轮）")

    def test_gate3_wb_session_inner_keys_exact_freeze(self):
        snap = self.wb_snapshot()
        # 正文统计分支（带有效模型调用的会话行）= 键集最全形态
        self.assertTrue(snap["session"]["speed_points"] is not None)
        self.assertEqual(set(snap["session"]), WB_SESSION_KEYS,
                         "wb session 内层键集漂移：新增键须显式登记 WB_SESSION_KEYS（门 3 棘轮）")

    def test_gate3_zcode_today_inner_keys_exact_freeze(self):
        """双向棘轮：zcode today 同款精确冻结（本夹具未定价模型 + _pricing 在场 →
        cost_usd 在场且为 None 形态、models 在场；改条件键规则须同步登记）。"""
        snap = self.zcode_snapshot()
        self.assertEqual(snap["host"], "zcode")
        today = snap["today"]
        self.assertEqual(set(today), ZCODE_TODAY_KEYS,
                         "zcode today 内层键集漂移：新增键须显式登记 ZCODE_TODAY_KEYS（门 3 棘轮）")
        # 未定价模型：cost_usd 键在场（_pricing 在场 + 今日有完成行），值如实为 None/0 形态
        self.assertIn("cost_usd", today)

    def test_gate3_wb_and_zcode_today_share_reconcilable_core(self):
        """两宿主 today 的公共键集 = 已对齐核心；差异集保持已知（P01 对齐补齐的延续）。"""
        wb = self.wb_snapshot()["today"]
        zc = self.zcode_snapshot()["today"]
        # 实际核对真实帧（非字面量自证）：公共核心逐键在两宿主帧内
        self.assertTrue(set(wb).issuperset(WB_TODAY_KEYS))
        self.assertTrue(set(zc).issuperset(ZCODE_TODAY_KEYS))
        shared = WB_TODAY_KEYS & ZCODE_TODAY_KEYS
        self.assertTrue(shared.issuperset({"requests", "input", "output", "cache_read",
                                           "total", "reasoning", "retries", "sessions",
                                           "started", "tool_calls", "models"}),
                         "两宿主 today 对齐核心键缩水：消费端按这些键跨宿主读帧")
        # 差异键逐个可解释（新增差异须在这里登记语义）：
        wb_only = WB_TODAY_KEYS - ZCODE_TODAY_KEYS
        zc_only = ZCODE_TODAY_KEYS - WB_TODAY_KEYS
        self.assertEqual(wb_only, {"new_sessions", "credits", "first_at", "ctx_max",
                                   "cost_partial", "cost_unknown", "tool_errors"})
        # v733（Issue #862 扩展）：agentUsage=zcode 侧主+子分区块（spec §11.3-ext；
        # WB 侧此口径由宿主自算不经本层），差异语义显式登记
        self.assertEqual(zc_only, {"turns", "avg_duration_ms", "avg_ttft_ms", "avg_tps",
                                   "duration_ms", "provider_count", "agentUsage"})


if __name__ == "__main__":
    unittest.main()
