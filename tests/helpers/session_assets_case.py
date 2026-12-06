# -*- coding: utf-8 -*-
"""会话资源中心数据层测试的公共底座。

加载被测模块 `plugins/zcode-token-usage-statusbar/assets_query.py` 与合成夹具，并提供「每个用例一份全新的合成 HOME」
的 TestCase：worker 的库路径、artifact 根、`home` 与环境全部注入，不读个人数据库、不读真实环境变量。测试文件之间
不互相导入（单文件独立运行时 `tests/` 不在顶层 `sys.path`），公共部分放在这里。
"""
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.py_test_support import load_module  # noqa: E402

MODULE = ROOT / "plugins" / "zcode-token-usage-statusbar" / "assets_query.py"
FIXTURE = ROOT / "tests" / "helpers" / "session_assets_fixture.py"
PROJECT_ALPHA = {"kind": "project", "host": "zcode", "hostId": "local", "projectId": "prj-alpha"}
PROJECT_BETA = {"kind": "project", "host": "zcode", "hostId": "local", "projectId": "prj-beta"}
ALPHA_DIR = "/synthetic/home/projects/alpha"       # 夹具里 alpha 项目的目录（合成路径）


def load_fixture_module(tag):
    """加载合成夹具模块。`tag` 只用来区分各个测试文件加载出来的模块实例。"""
    return load_module("session_assets_fixture_" + tag, FIXTURE)


def register_session(fx, name, session_id, task_type="interactive", parent=None):
    """按指定的字面 id 登记会话（夹具的 `session()` 只生成 uuid 形态的 id）。"""
    now = fx._now()
    fx._con.execute(
        "insert into session (id, project_id, parent_id, slug, directory, title, version, time_created,"
        " time_updated, task_type) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (session_id, "prj_" + name, parent, "slug-" + name, ALPHA_DIR, "Synthetic " + name, "0.18.3", now, now,
         task_type))
    fx.sessions[name] = session_id
    return session_id


def mark_purging(fx, session_name):
    """清理进行中但会话行还在（与夹具 `purge()` 删掉会话行的形态互补）。"""
    sid = fx.sessions[session_name]
    fx._con.execute(
        "insert into session_purge (session_id, root_id, operation_id, retained_artifacts, workspace_path,"
        " workspace_identity, state) values (?, ?, ?, '[]', ?, null, 'deleting')",
        (sid, sid, "op-" + session_name, ALPHA_DIR))


def mark_remote(fx, session_name):
    fx._con.execute("update session set workspace_id = 'ws-synthetic' where id = ?", (fx.sessions[session_name],))


def file_part(uri, filename=None, **metadata):
    """一个 artifact 形态的 file part（夹具 `message()` 接收的原样字典）。"""
    part = {"type": "file", "mime": "image/png", "url": uri, "metadata": dict(metadata, storageKind="artifact")}
    if filename:
        part["filename"] = filename
    return part


def load_modules(tag):
    """加载被测模块与合成夹具模块，返回 `(aq, fxm)`。`tag` 区分各个测试文件加载出来的模块实例：
    类对象彼此独立，`mock.patch.object` 不会串到别的测试文件。"""
    saved = list(sys.path)
    try:
        return _unsliced(load_module("assets_query_" + tag, MODULE)), load_fixture_module(tag)
    finally:
        sys.path[:] = saved              # 被测模块为了 import 同目录的 zusage 改了 sys.path，不带给别的测试


UNSLICED_MS = 24 * 60 * 60 * 1000        # 测试里 worker 的缺省时间片：实际上不按墙钟切分


def _unsliced(aq):
    """把加载出来的模块的 `Worker` 换成「缺省时间片不设墙钟上限」的子类。

    产品按墙钟时间片推进索引（登记范围时一片、之后每帧一片），这是设计行为；机器满载时一片可能只扫了一两个成员，
    那一刻的 list / snapshot 是 `complete` 为假的中间态。绝大多数用例的前提是「登记之后索引已经建完」，原先靠
    缺省的 250 毫秒够用来保证——满载时不够，翻页用例就会拿没建完的全量去比建完之后的各页。要验证分片推进的用例
    显式传 0（每片恰好一个成员），不受这里影响。"""
    class Worker(aq.Worker):
        def __init__(self, *args, **kwargs):
            kwargs.setdefault("open_slice_ms", UNSLICED_MS)
            kwargs.setdefault("slice_ms", UNSLICED_MS)
            super().__init__(*args, **kwargs)

    aq.Worker = Worker
    return aq


class FixtureCase(unittest.TestCase):
    """每个用例一份全新的合成 HOME。子类按需改写 `TAG`（只影响加载出来的模块实例名）。
    清理顺序是先关夹具连接再删目录（Windows 上打开着的连接会让删目录失败）。"""

    TAG = "case"

    @classmethod
    def setUpClass(cls):
        cls.aq, cls.fxm = load_modules(cls.TAG)

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="zusage-assets-")
        self.addCleanup(self.tmp.cleanup)
        self.fx = self.fxm.build_default(self.tmp.name)
        self.addCleanup(self.fx.close)
        self.db_path = self.fx.db_path
        self.worker = self.aq.Worker(db_path=lambda: self.db_path, artifact_root=str(self.fx.artifacts_dir),
                                     home=str(self.fx.home), env={})
        self._counter = 0

    def _request(self, op, **args):
        self._counter += 1
        response = self.worker.handle(dict(args, id=self._counter, op=op))
        self.assertEqual(response["id"], self._counter)
        return response

    def members(self, *names, archived=()):
        return [{"sessionId": self.fx.sessions[name], "title": "T " + name, "archived": name in archived}
                for name in names]

    def open(self, generation, sessions, scope=None):
        if scope is None:
            scope = PROJECT_ALPHA
        if isinstance(scope, dict):
            scope = dict(scope)           # 非 dict 原样透传：负例要测到被测模块的校验，而不是测试助手先炸
        return self._request("open_scope", generation=generation, scope=scope, sessions=sessions)

    def call(self, op, generation, **args):
        return self._request(op, generation=generation, **args)

    @staticmethod
    def payload(response):
        """成功应答去掉信封（`id`、`ok`）后的载荷。"""
        return {name: value for name, value in response.items() if name not in ("id", "ok")}

    def ok(self, response):
        self.assertTrue(response.get("ok"), response)
        return response

    def assertError(self, response, code, reason=None):
        self.assertFalse(response.get("ok"), response)
        self.assertEqual(response["error"]["code"], code, response)
        if reason is not None:
            self.assertEqual(response["error"]["reason"], reason, response)
        return response

    def items(self, generation, **extra):
        return self.ok(self.call("list", generation, **extra))["items"]

    def names(self, generation, collection=None):
        extra = {"filter": {"collection": collection}} if collection else {}
        return sorted(item["name"] for item in self.items(generation, **extra))

    def by_name(self, generation, name):
        matches = [item for item in self.items(generation) if item["name"] == name]
        self.assertEqual(len(matches), 1, matches)
        return matches[0]

    def references(self, generation, asset_id):
        return self.ok(self.call("references", generation, assetId=asset_id))["items"]

    def all_roots(self, generation):
        """默认集合与引用集合里全部引用所属的根成员。"""
        roots = set()
        for collection in (None, "references"):
            for item in self.items(generation, **({"filter": {"collection": collection}} if collection else {})):
                roots.update(ref["sessionId"] for ref in self.references(generation, item["assetId"]))
        return roots
