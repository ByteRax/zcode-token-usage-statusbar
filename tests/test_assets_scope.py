# -*- coding: utf-8 -*-
"""会话资源中心数据层的范围登记测试（specs/session-assets-data.md §4、§5.2、§11）。

覆盖：同目录项目隔离、归档、无用量行、删除 / 清理中 / 远端成员、移动、代际规则、空范围与未知状态、坏行计数、
超时成员、刷新失败、子代理聚合（环、深度、侧边对话、被排除的子会话、成员不重复计）、fork 继承与 artifact 的
会话绑定、成员清单与范围校验、参数化与只读。数据库一律是 `tests/helpers/session_assets_fixture.py` 的合成库，
worker 的库路径、artifact 根、`home` 与环境全部注入，不读个人数据库、不读真实环境变量。
"""
import json
import sqlite3
import sys
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.helpers.session_assets_case import (  # noqa: E402
    ALPHA_DIR, PROJECT_ALPHA, PROJECT_BETA, FixtureCase, file_part, mark_purging, mark_remote, register_session)

SHARED_PNG_RGB = (200, 10, 10)                      # 夹具里 alpha 与 beta 两个项目各上传一次的同内容图片


class _ScopeCase(FixtureCase):
    TAG = "scope"


class ScopeIsolationTests(_ScopeCase):
    def test_two_projects_on_the_same_directory_never_see_each_other(self):
        fx = self.fx
        # 同一目录上的第二个项目：宿主给两者的 directory 与 CLI project_id 完全相同
        fx.session("gamma-main", directory=ALPHA_DIR)
        fx.upload("gamma-main", "gamma-upload", "shared.png", self.fxm.tiny_png(5, 5, SHARED_PNG_RGB), mime="image/png")
        fx._con.commit()
        self.ok(self.open(1, self.members("alpha-main")))
        alpha_shared = self.by_name(1, "shared.png")
        self.ok(self.open(2, self.members("gamma-main"), scope=PROJECT_BETA))
        self.assertEqual(self.names(2), ["shared.png"])
        gamma = self.by_name(2, "shared.png")
        self.assertNotEqual(gamma["assetId"], alpha_shared["assetId"])
        self.assertEqual([ref["sessionId"] for ref in self.references(2, gamma["assetId"])], [fx.sessions["gamma-main"]])
        # 拿 A 的 ID 查 B：解析不到，不借同内容实体
        self.assertError(self.call("detail", 2, assetId=alpha_shared["assetId"]), "stale_generation", "unknown_asset")
        self.assertError(self.call("references", 2, assetId=alpha_shared["assetId"]), "stale_generation", "unknown_asset")
        self.assertError(self.call("content", 2, assetId=alpha_shared["assetId"], mode="image"),
                         "stale_generation", "unknown_asset")
        self.assertError(self.call("locator", 2, assetId=alpha_shared["assetId"]), "stale_generation", "unknown_asset")
        # 换回 alpha（新代际）：只看到 alpha 自己的引用，响应里不出现另一个项目的任何痕迹
        self.ok(self.open(3, self.members("alpha-main")))
        alpha_shared = self.by_name(3, "shared.png")
        self.assertNotEqual(alpha_shared["assetId"], gamma["assetId"])
        self.assertEqual([ref["sessionId"] for ref in self.references(3, alpha_shared["assetId"])],
                         [fx.sessions["alpha-main"]])
        dumped = json.dumps([self.call("snapshot", 3), self.call("list", 3), self.call("sessions", 3),
                             self.call("list", 3, filter={"collection": "references"})])
        self.assertNotIn("gamma", dumped)

    def test_workers_are_independent(self):
        """多窗口：两个 worker（两个扩展实例）各自持范围，彼此的 ID 互不可解析。"""
        other = self.aq.Worker(db_path=lambda: self.fx.db_path, artifact_root=str(self.fx.artifacts_dir),
                               home=str(self.fx.home), env={})
        self.ok(self.open(1, self.members("alpha-main")))
        alpha_shared = self.by_name(1, "shared.png")["assetId"]
        response = other.handle({"id": 1, "op": "open_scope", "generation": 1, "scope": dict(PROJECT_BETA),
                                 "sessions": self.members("beta-main")})
        self.assertTrue(response["ok"], response)
        beta_asset = other.handle({"id": 2, "op": "list", "generation": 1})["items"][0]["assetId"]
        self.assertError(self.call("detail", 1, assetId=beta_asset), "stale_generation", "unknown_asset")
        foreign = other.handle({"id": 3, "op": "detail", "generation": 1, "assetId": alpha_shared})
        self.assertEqual(foreign["error"], {"code": "stale_generation", "reason": "unknown_asset"})

    def test_archived_member_passes_through_and_filters(self):
        fx = self.fx
        members = self.members("alpha-main", "alpha-legacy-id", archived=("alpha-legacy-id",))
        self.ok(self.open(1, members))
        refs = self.references(1, self.by_name(1, "legacy.png")["assetId"])
        self.assertEqual([(ref["archived"], ref["sessionTitle"]) for ref in refs], [(True, "T alpha-legacy-id")])
        self.assertIn("legacy.png", self.names(1))
        self.assertNotIn("legacy.png", sorted(item["name"] for item in self.items(1, filter={"archived": "exclude"})))
        only = self.items(1, filter={"archived": "only"})
        self.assertEqual([item["name"] for item in only], ["legacy.png"])
        self.assertTrue(all(ref["archived"] for ref in self.references(1, only[0]["assetId"])))
        session = next(s for s in self.ok(self.call("sessions", 1))["items"]
                       if s["sessionId"] == fx.sessions["alpha-legacy-id"])
        self.assertTrue(session["archived"])

    def test_titles_come_from_the_member_list_not_the_database(self):
        """库里的会话标题是 `Synthetic …`；引用上的标题只能来自扩展进程给的成员清单。"""
        self.ok(self.open(1, self.members("alpha-main")))
        refs = self.references(1, self.by_name(1, "report.md")["assetId"])
        self.assertEqual(refs[0]["sessionTitle"], "T alpha-main")
        self.assertNotIn("Synthetic", json.dumps(refs))

    def test_sessions_without_usage_rows_are_still_listed(self):
        tables = {row[0] for row in self.fx._con.execute("select name from sqlite_master where type = 'table'")}
        self.assertNotIn("model_usage", tables)        # 合成库里根本没有用量表：数据层不依赖它
        self.ok(self.open(1, self.members("alpha-no-usage", "alpha-main")))
        session = next(s for s in self.ok(self.call("sessions", 1))["items"]
                       if s["sessionId"] == self.fx.sessions["alpha-no-usage"])
        self.assertEqual((session["assets"], session["references"], session.get("excluded")), (0, 0, None))
        self.assertEqual(self.ok(self.call("snapshot", 1))["status"], "ready")
        self.assertIn("report.md", self.names(1))

    def test_moving_a_session_out_removes_its_assets_on_refresh(self):
        self.ok(self.open(1, self.members("alpha-main", "alpha-formats", "alpha-workflow")))
        before = {item["name"]: item["assetId"] for item in self.items(1)}
        gif_name = next(item["name"] for item in self.items(1) if item.get("mime") == "image/gif")
        moved = [before[gif_name], before["workflow.png"]]
        second = self.ok(self.open(1, self.members("alpha-main")))
        self.assertFalse(second["refreshing"])
        after = {item["name"]: item["assetId"] for item in self.items(1)}
        self.assertEqual(set(after), set(before) - {gif_name, "workflow.png"})
        for name, asset_id in after.items():
            self.assertEqual(asset_id, before[name], name)      # 幸存实体 ID 不变
        for asset_id in moved:
            self.assertError(self.call("detail", 1, assetId=asset_id), "stale_generation", "unknown_asset")
            self.assertError(self.call("content", 1, assetId=asset_id, mode="thumbnail"),
                             "stale_generation", "unknown_asset")
        listed = {s["sessionId"] for s in self.ok(self.call("sessions", 1))["items"]}
        self.assertEqual(listed, {self.fx.sessions["alpha-main"]})

    def test_new_data_appears_after_a_same_generation_refresh(self):
        self.ok(self.open(1, self.members("alpha-main")))
        before = {item["name"]: item["assetId"] for item in self.items(1)}
        revision = self.ok(self.call("snapshot", 1))["revision"]
        self.fx.upload("alpha-main", "late-upload", "late.png", self.fxm.tiny_png(7, 3), mime="image/png")
        self.fx._con.commit()
        self.ok(self.open(1, self.members("alpha-main")))
        after = {item["name"]: item["assetId"] for item in self.items(1)}
        self.assertEqual(set(after), set(before) | {"late.png"})
        for name, asset_id in before.items():
            self.assertEqual(after[name], asset_id, name)
        self.assertGreater(self.ok(self.call("snapshot", 1))["revision"], revision)   # 修订号不回退

    def test_new_generation_rebinds_and_invalidates_every_old_id(self):
        members = self.members("alpha-main")
        first = self.ok(self.open(1, members))
        old = {item["name"]: item["assetId"] for item in self.items(1)}
        old_ref = self.references(1, old["report.md"])[0]["refId"]
        second = self.ok(self.open(2, members))
        new = {item["name"]: item["assetId"] for item in self.items(2)}
        self.assertEqual(set(new), set(old))
        self.assertTrue(all(new[name] != old[name] for name in old))
        self.assertEqual(first["counts"], second["counts"])
        self.assertError(self.call("list", 1), "stale_generation", "generation_mismatch")
        self.assertError(self.call("detail", 2, assetId=old["report.md"]), "stale_generation", "unknown_asset")
        self.assertError(self.call("check_reference", 2, refId=old_ref), "stale_generation", "unknown_reference")

    def test_generation_rules(self):
        members = self.members("alpha-main")
        self.ok(self.open(41, members))                       # 没有当前范围：任意代际都接受
        self.assertError(self.open(40, members), "stale_generation", "generation_mismatch")
        self.ok(self.call("list", 41))                        # 被拒的登记不改变现状
        self.assertError(self.open(41, members, scope=PROJECT_BETA), "scope_mismatch", "scope_changed")
        self.ok(self.call("list", 41))
        for bad in (0, -1, True, "1", 1.0, 1 << 31, None):
            with self.subTest(generation=bad):
                self.assertError(self.open(bad, members), "invalid_input", "bad_generation")
        self.assertError(self.call("list", 42), "stale_generation", "generation_mismatch")
        self.assertError(self.call("list", 40), "stale_generation", "generation_mismatch")

    def test_session_scope_lists_only_that_session(self):
        fx = self.fx
        scope = {"kind": "session", "host": "zcode", "hostId": "local", "sessionId": fx.sessions["alpha-main"],
                 "workspaceKey": "wk-main"}
        member = [{"sessionId": fx.sessions["alpha-main"], "title": "t", "archived": False, "status": "idle",
                   "updatedAt": 1790000000000}]
        opened = self.ok(self.open(1, member, scope=scope))
        self.assertEqual(opened["scope"], {"kind": "session", "sessions": 1})
        session = self.ok(self.call("sessions", 1))["items"][0]
        self.assertEqual((session["status"], session["updatedAt"]), ("idle", 1790000000000))
        self.assertEqual(self.all_roots(1), {fx.sessions["alpha-main"]})      # 含聚合来的子代理引用
        # workspaceKey 参与范围相等比较：同代际换 key 是另一个范围
        self.assertError(self.open(1, member, scope=dict(scope, workspaceKey="wk-other")),
                         "scope_mismatch", "scope_changed")
        self.ok(self.call("list", 1))

    def test_empty_scope_reports_empty_not_error(self):
        opened = self.ok(self.open(1, []))
        self.assertEqual(opened["status"], "empty")
        self.assertEqual(opened["counts"]["assets"], 0)
        page = self.ok(self.call("list", 1))
        self.assertEqual((page["items"], page["complete"], page["nextCursor"]), ([], True, None))
        self.assertEqual(self.ok(self.call("sessions", 1))["items"], [])

    def test_scope_with_only_excluded_members_is_empty_but_says_why(self):
        opened = self.ok(self.open(1, self.members("alpha-deleted", "alpha-purging")))
        self.assertEqual(opened["status"], "empty")
        self.assertEqual(opened["diagnostics"]["excludedSessions"],
                         {"missing": 1, "deleted": 1, "purging": 0, "remote": 0})
        self.assertEqual([(s.get("excluded"), s["assets"]) for s in self.ok(self.call("sessions", 1))["items"]],
                         [("deleted", 0), ("missing", 0)])


class MemberExclusionTests(_ScopeCase):
    def setUp(self):
        super().setUp()
        fx = self.fx
        fx.session("alpha-remote")
        fx.paste_image("alpha-remote", "remote-paste")
        mark_remote(fx, "alpha-remote")
        fx.session("alpha-purging-live")
        fx.paste_image("alpha-purging-live", "purging-live-paste")
        mark_purging(fx, "alpha-purging-live")
        fx._con.commit()

    def test_deleted_purging_and_remote_members_are_listed_but_not_read(self):
        fx = self.fx
        self.ok(self.open(1, self.members("alpha-deleted", "alpha-purging", "alpha-remote", "alpha-purging-live",
                                          "alpha-main")))
        diagnostics = self.ok(self.call("snapshot", 1))["diagnostics"]
        self.assertEqual(diagnostics["excludedSessions"], {"missing": 1, "deleted": 1, "purging": 1, "remote": 1})
        sessions = {s["sessionId"]: s for s in self.ok(self.call("sessions", 1))["items"]}
        for name, reason in (("alpha-deleted", "deleted"), ("alpha-purging", "missing"), ("alpha-remote", "remote"),
                             ("alpha-purging-live", "purging")):
            self.assertEqual(sessions[fx.sessions[name]].get("excluded"), reason, name)
            self.assertEqual((sessions[fx.sessions[name]]["assets"], sessions[fx.sessions[name]]["references"]), (0, 0))
        self.assertEqual(self.all_roots(1), {fx.sessions["alpha-main"]})

    def test_session_scope_rejects_a_remote_member(self):
        fx = self.fx
        scope = {"kind": "session", "host": "zcode", "hostId": "local", "sessionId": fx.sessions["alpha-remote"],
                 "workspaceKey": "ws"}
        self.assertError(self.open(1, [{"sessionId": fx.sessions["alpha-remote"], "title": "t", "archived": False}],
                                   scope=scope), "remote_unsupported", "remote_member")
        # 登记失败后查询回同一个错误，不折成空
        self.assertError(self.call("list", 1), "remote_unsupported", "remote_member")


class UnknownStateTests(_ScopeCase):
    def test_missing_database_is_an_error_not_empty(self):
        self.db_path = self.fx.db_path.with_name("absent.sqlite")
        self.assertError(self.open(1, self.members("alpha-main")), "unavailable", "database_not_found")
        self.assertError(self.call("list", 1), "unavailable", "database_not_found")
        self.assertError(self.call("snapshot", 1), "unavailable", "database_not_found")
        # 同代际重试（故障消失）走刷新语义，恢复后正常出数
        self.db_path = self.fx.db_path
        opened = self.ok(self.open(1, self.members("alpha-main")))
        self.assertEqual(opened["status"], "ready")
        self.assertIn("report.md", self.names(1))

    def test_unrecognized_schema_is_rejected(self):
        good = ("create table session (id text primary key, parent_id text, task_type text, time_deleted integer)",
                "create table message (id text primary key, session_id text, data text)")
        with tempfile.TemporaryDirectory(prefix="zusage-assets-schema-") as tmp:
            path = Path(tmp) / "db.sqlite"
            con = sqlite3.connect(str(path))
            for statement in good + ("create table part (id text primary key, message_id text, session_id text)",):
                con.execute(statement)          # part 缺 data 列
            con.commit()
            con.close()
            self.db_path = path
            self.assertError(self.open(1, self.members("alpha-main")), "schema_unsupported", "missing_column")
            con = sqlite3.connect(str(path))
            con.execute("drop table part")
            con.execute("create table part (id text primary key, message_id text, session_id text, data text)")
            con.execute("drop table message")   # 缺表
            con.commit()
            con.close()
            self.assertError(self.open(1, self.members("alpha-main")), "schema_unsupported", "missing_table")
            self.assertError(self.call("list", 1), "schema_unsupported", "missing_table")

    def test_not_a_database_is_rejected(self):
        with tempfile.TemporaryDirectory(prefix="zusage-assets-garbage-") as tmp:
            path = Path(tmp) / "db.sqlite"
            path.write_bytes(b"this is not a sqlite database at all" * 16)
            self.db_path = path
            response = self.open(1, self.members("alpha-main"))
        self.assertError(response, "unavailable")
        self.assertIn(response["error"]["reason"], ("database_error", "io_error"))

    def test_unresolvable_artifact_root_leaves_inline_assets_readable(self):
        worker = self.aq.Worker(db_path=lambda: self.fx.db_path, artifact_root=None, home=str(self.fx.home),
                                env={"ZCODE_STORAGE_DIR": "relative/dir"})
        response = worker.handle({"id": 1, "op": "open_scope", "generation": 1, "scope": dict(PROJECT_ALPHA),
                                  "sessions": self.members("alpha-main")})
        self.assertTrue(response["ok"], response)
        self.assertEqual(response["diagnostics"]["artifactRoot"], "unresolvable")
        self.assertNotEqual(response["status"], "empty")
        items = worker.handle({"id": 2, "op": "list", "generation": 1})["items"]
        by_storage = {}
        for item in items:
            by_storage.setdefault(item["storageKind"], []).append(item)
        self.assertEqual({item["availability"] for item in by_storage["artifact"]}, {"missing"})
        self.assertTrue(all(item["availabilityReason"] == "artifact_missing" for item in by_storage["artifact"]))
        self.assertEqual({item["availability"] for item in by_storage["inline"]}, {"available"})
        self.assertGreater(len(by_storage["inline"]), 0)

    def test_legacy_generation_schema_works_like_the_current_one(self):
        with tempfile.TemporaryDirectory(prefix="zusage-assets-legacy-") as tmp:
            legacy = self.fxm.build_legacy_schema(tmp)
            try:
                worker = self.aq.Worker(db_path=lambda: legacy.db_path, artifact_root=str(legacy.artifacts_dir),
                                        home=str(legacy.home), env={})
                sessions = [{"sessionId": legacy.sessions[name], "title": "T " + name, "archived": False}
                            for name in legacy.sessions if name.startswith("alpha")]
                response = worker.handle({"id": 1, "op": "open_scope", "generation": 1, "scope": dict(PROJECT_ALPHA),
                                          "sessions": sessions})
                self.assertTrue(response["ok"], response)
                legacy_names = sorted(item["name"] for item in
                                      worker.handle({"id": 2, "op": "list", "generation": 1})["items"])
            finally:
                legacy.close()
        self.ok(self.open(1, self.members(*(name for name in self.fx.sessions if name.startswith("alpha")))))
        self.assertEqual(legacy_names, self.names(1))


class BadRowTests(_ScopeCase):
    def test_bad_rows_are_counted_not_fatal(self):
        fx = self.fx
        # 坏 JSON 且含 "file" 的行：过得了 SQL 预过滤，必须在 Python 侧被计入而不是让范围失败
        fx.raw_message("alpha-formats", "user", '{"type":"file","mime":"image/png","url":"zcode-artifact://')
        # 非 user 角色的 file part、语义来源不是 real_user 的 file part：来源未经证实，不进任何集合
        fx.raw_message("alpha-formats", "assistant", json.dumps(file_part(fx.uris["paste-a"])))
        mid = "msg_" + self.fxm._uuid("agent-origin", "alpha-formats")
        now = fx._now()
        fx._con.execute("insert into message (id, session_id, time_created, time_updated, data) values (?, ?, ?, ?, ?)",
                        (mid, fx.sessions["alpha-formats"], now, now,
                         json.dumps({"role": "user", "semantics": {"origin": "agent_runtime"}})))
        fx._con.execute("insert into part (id, message_id, session_id, time_created, time_updated, data, sequence)"
                        " values (?, ?, ?, ?, ?, ?, 0)",
                        ("part_" + self.fxm._uuid("agent-origin-part", mid), mid, fx.sessions["alpha-formats"], now, now,
                         json.dumps(file_part(fx.uris["paste-a"]))))
        # 没有 semantics 的用户消息：真库里存在这种形态，照常进入集合
        plain_uri = fx.artifact("alpha-formats", "no-semantics", "attachment-no-semantics", self.fxm.tiny_png(9, 1))
        fx.raw_message("alpha-formats", "user", json.dumps(file_part(plain_uri, "no-semantics.png")))
        # 孤儿 part（消息行已删）
        orphan_mid = fx.raw_message("alpha-formats", "user",
                                    json.dumps(file_part(fx.artifact("alpha-formats", "orphan", "attachment-orphan",
                                                                     self.fxm.tiny_png(9, 2)), "orphan.png")))
        fx._con.execute("pragma foreign_keys = off")
        fx._con.execute("delete from message where id = ?", (orphan_mid,))
        fx._con.execute("pragma foreign_keys = on")
        # 跨会话的 part：part.session_id 被改成另一个会话，消息却属于本会话
        cross_mid = fx.raw_message("alpha-formats", "user",
                                   json.dumps(file_part(fx.artifact("alpha-formats", "cross", "attachment-cross",
                                                                    self.fxm.tiny_png(9, 3)), "cross.png")))
        fx._con.execute("update part set session_id = ? where message_id = ?",
                        (fx.sessions["alpha-workflow"], cross_mid))
        fx._con.commit()
        opened = self.ok(self.open(1, self.members("alpha-formats", "alpha-workflow")))
        self.assertEqual(opened["diagnostics"]["unreadableParts"], 1)
        self.assertEqual(opened["diagnostics"]["excludedParts"],
                         {"nonUserMessage": 2, "unsupportedStorage": 0, "resourceSource": 0, "crossSession": 1, "orphan": 1})
        names = self.names(1)
        self.assertIn("no-semantics.png", names)
        self.assertNotIn("orphan.png", names)
        self.assertNotIn("cross.png", names)
        self.assertEqual(self.ok(self.call("snapshot", 1))["status"], "ready")

    def test_file_url_parts_are_not_supported_storage(self):
        """`file:///etc/passwd` 形态的 file part（夹具 alpha-broken）：宿主的 remote_ref 之类，不进任何集合。"""
        opened = self.ok(self.open(1, self.members("alpha-broken")))
        self.assertEqual(opened["diagnostics"]["excludedParts"]["unsupportedStorage"], 1)
        self.assertEqual(sorted(item["name"] for item in self.items(1) + self.items(1, filter={"collection": "references"})
                                if "passwd" in item["name"]), [])

    def test_timed_out_member_marks_the_scope_partial_without_losing_the_rest(self):
        target = self.fx.sessions["alpha-formats"]
        original = self.aq.ScopeIndex._execute

        def flaky(index, con, sql, params=()):
            if params == (target,) and "from part" in sql:
                raise sqlite3.OperationalError("interrupted")
            return original(index, con, sql, params)

        with mock.patch.object(self.aq.ScopeIndex, "_execute", flaky):
            opened = self.ok(self.open(1, self.members("alpha-formats", "alpha-workflow", "alpha-main")))
        self.assertEqual(opened["status"], "partial")
        self.assertEqual(opened["diagnostics"]["timedOutSessions"], [target])
        page = self.ok(self.call("list", 1))
        self.assertFalse(page["complete"])
        names = [item["name"] for item in page["items"]]
        self.assertIn("workflow.png", names)
        self.assertFalse(any(item.get("mime") == "image/gif" for item in page["items"]))
        self.assertFalse(self.ok(self.call("sessions", 1))["complete"])
        session = next(s for s in self.ok(self.call("sessions", 1))["items"] if s["sessionId"] == target)
        self.assertEqual((session["scanned"], session["assets"]), (True, 0))
        # 同代际刷新（故障已消失）后恢复完整
        self.assertEqual(self.ok(self.open(1, self.members("alpha-formats", "alpha-workflow", "alpha-main")))["status"],
                         "ready")
        self.assertEqual(self.ok(self.call("snapshot", 1))["diagnostics"]["timedOutSessions"], [])
        self.assertTrue(self.ok(self.call("list", 1))["complete"])

    def test_python_side_parsing_time_counts_toward_the_member_budget(self):
        """`instr` 预过滤只保证行里出现 "file" 子串，命中的行要在 Python 侧逐行解析——这部分耗时不归 SQLite 的
        进度回调管。批次之间另查成员的墙钟预算：超了与语句超时同样处理（成员标 timedOut、范围 partial），
        不让一个体量异常的会话卡住 worker。"""
        fx = self.fx
        sid = fx.sessions["alpha-main"]
        self.ok(self.open(1, self.members("alpha-main")))
        expected = sorted(item["name"] for item in self.items(1))       # 加体量行之前的正常结果
        mid = fx.message("alpha-main", [])
        fx._con.executemany(
            "insert into part (id, message_id, session_id, time_created, time_updated, data, sequence)"
            " values (?, ?, ?, 1, 1, ?, ?)",
            [("part_bulk_%d" % n, mid, sid, json.dumps({"type": "text", "attachments": ["file"]}), n + 1)
             for n in range(450)])                       # 三批，每批 200 行；都不是 file part
        fx._con.commit()
        ticks = iter(range(0, 10 ** 9, 10))               # 每次读时钟前进 10 秒
        with mock.patch.object(self.aq.ScopeIndex, "_clock", staticmethod(lambda: next(ticks))):
            opened = self.ok(self.open(1, self.members("alpha-main")))
        self.assertEqual(opened["status"], "partial")
        self.assertEqual(opened["diagnostics"]["timedOutSessions"], [sid])
        self.assertFalse(opened["diagnostics"]["timedOutTruncated"])
        self.assertFalse(self.ok(self.call("list", 1))["complete"])
        # 根会话在预算用掉前扫到的资源保留（体量行本身不是 file part，不产出实体）；没轮到的子会话不出现
        timed_out = sorted(item["name"] for item in self.items(1))
        self.assertEqual(set(timed_out), set(expected) - {"child.png"})
        # 负例自检：同一份数据在真实时钟下正常扫完——上面的 partial 只来自成员墙钟预算这一道闸
        self.assertEqual(self.ok(self.open(1, self.members("alpha-main")))["status"], "ready")
        self.assertTrue(self.ok(self.call("list", 1))["complete"])
        self.assertEqual(sorted(item["name"] for item in self.items(1)), expected)

    def test_timed_out_list_is_bounded_and_the_rest_is_only_counted(self):
        original = self.aq.ScopeIndex._execute

        def flaky(index, con, sql, params=()):
            if "from part" in sql:
                raise sqlite3.OperationalError("interrupted")
            return original(index, con, sql, params)

        with mock.patch.object(self.aq, "MAX_TIMED_OUT", 1), \
                mock.patch.object(self.aq.ScopeIndex, "_execute", flaky):
            opened = self.ok(self.open(1, self.members("alpha-main", "beta-main")))
        diagnostics = opened["diagnostics"]
        self.assertEqual((len(diagnostics["timedOutSessions"]), diagnostics["timedOutTruncated"]), (1, True))
        self.assertEqual(opened["status"], "partial")
        self.assertFalse(self.ok(self.call("list", 1))["complete"])

    def test_database_error_fails_the_scope_instead_of_reporting_zero(self):
        def locked(index, con, sql, params=()):
            raise sqlite3.OperationalError("database is locked")

        with mock.patch.object(self.aq.ScopeIndex, "_execute", locked):
            self.assertError(self.open(1, self.members("alpha-main")), "unavailable", "database_locked")
        self.assertError(self.call("list", 1), "unavailable", "database_locked")
        self.assertError(self.call("snapshot", 1), "unavailable", "database_locked")

    def test_failed_refresh_keeps_serving_the_old_index(self):
        fx = self.fx
        self.ok(self.open(1, self.members("alpha-main")))
        before = self.names(1)
        self.db_path = fx.db_path.with_name("gone.sqlite")
        self.assertError(self.open(1, self.members("alpha-main")), "unavailable", "database_not_found")
        self.assertIsNone(self.worker.pending)
        self.assertEqual(self.names(1), before)
        fx.upload("alpha-main", "after-recovery", "after.png", self.fxm.tiny_png(4, 8), mime="image/png")
        fx._con.commit()
        self.db_path = fx.db_path
        self.ok(self.open(1, self.members("alpha-main")))
        self.assertEqual(self.names(1), sorted(before + ["after.png"]))

    def test_scanning_in_slices_serves_what_is_discovered(self):
        """首片预算很小时登记返回 loading / partial，已发现的部分立即可查，推进完成后才报完整。"""
        fx = self.fx
        for index in range(6):
            fx.upload("alpha-main", "bulk-%d" % index, "bulk-%d.png" % index, self.fxm.tiny_png(2, 2 + index), mime="image/png")
        fx._con.commit()
        # 片预算 0 = 每片恰好扫一个成员（0.05 毫秒在 Windows 上切不出片：time.monotonic 约 15.6 毫秒才走一格）
        self.worker = self.aq.Worker(db_path=lambda: self.db_path, artifact_root=str(fx.artifacts_dir),
                                     home=str(fx.home), env={}, open_slice_ms=0, slice_ms=0)
        first = self.ok(self.open(1, self.members("alpha-main", "alpha-formats", "alpha-workflow")))
        self.assertIn(first["status"], ("loading", "partial"))
        self.assertLess(first["progress"]["doneSessions"], 3)
        page = self.ok(self.call("list", 1))
        self.assertFalse(page["complete"])
        self.assertEqual(page["progress"]["state"], "scanning")
        seen = set()
        while not page["complete"]:
            seen.update(item["name"] for item in page["items"])
            page = self.ok(self.call("list", 1))
        seen.update(item["name"] for item in page["items"])
        self.assertEqual(seen, set(self.names(1)))
        self.assertEqual(self.ok(self.call("snapshot", 1))["status"], "ready")


class AggregationTests(_ScopeCase):
    def test_subagent_children_aggregate_under_the_root_member(self):
        fx = self.fx
        fx.session("alpha-grandchild", task_type="subagent_child", parent=fx.sessions["alpha-child"], id_form="subagent")
        fx.upload("alpha-grandchild", "grandchild-upload", "grandchild.png", self.fxm.tiny_png(3, 5), mime="image/png")
        fx._con.commit()
        self.ok(self.open(1, self.members("alpha-main")))
        names = self.names(1)
        self.assertIn("child.png", names)
        self.assertIn("grandchild.png", names)
        for name in ("child.png", "grandchild.png"):
            refs = self.references(1, self.by_name(1, name)["assetId"])
            self.assertEqual([(ref["sessionId"], ref.get("agentRole"), ref.get("inherited")) for ref in refs],
                             [(fx.sessions["alpha-main"], "subagent", None)])
        session = self.ok(self.call("sessions", 1))["items"][0]
        self.assertEqual((session["agentChildren"], session["assets"]), (2, 13))

    def test_a_child_listed_as_a_member_is_counted_once_as_its_own_root(self):
        fx = self.fx
        self.ok(self.open(1, self.members("alpha-main", "alpha-child")))
        child = self.by_name(1, "child.png")
        self.assertEqual(child["referenceCount"], 1)
        refs = self.references(1, child["assetId"])
        self.assertEqual((refs[0]["sessionId"], "agentRole" in refs[0]), (fx.sessions["alpha-child"], False))
        sessions = {s["sessionId"]: s for s in self.ok(self.call("sessions", 1))["items"]}
        self.assertEqual(sessions[fx.sessions["alpha-main"]].get("agentChildren", 0), 0)
        self.assertEqual(sessions[fx.sessions["alpha-child"]]["assets"], 1)

    def test_child_chain_depth_is_bounded(self):
        fx = self.fx
        parent = fx.sessions["alpha-main"]
        for index in range(20):
            name = "alpha-deep-%02d" % index
            fx.session(name, task_type="subagent_child", parent=parent, id_form="subagent")
            fx.upload(name, "deep-upload", "deep-%02d.png" % index, self.fxm.tiny_png(2, 2 + index), mime="image/png")
            parent = fx.sessions[name]
        fx._con.commit()
        self.ok(self.open(1, self.members("alpha-main")))
        deep = sorted(name for name in self.names(1) if name.startswith("deep-"))
        self.assertEqual(deep, ["deep-%02d.png" % index for index in range(16)])

    def test_child_cycle_terminates(self):
        fx = self.fx
        fx.session("alpha-c1", task_type="subagent_child", id_form="subagent")
        fx.session("alpha-c2", task_type="subagent_child", parent=fx.sessions["alpha-c1"], id_form="subagent")
        fx.upload("alpha-c1", "c1-upload", "c1.png", self.fxm.tiny_png(2, 3), mime="image/png")
        fx.upload("alpha-c2", "c2-upload", "c2.png", self.fxm.tiny_png(2, 4), mime="image/png")
        fx._con.execute("update session set parent_id = ? where id = ?", (fx.sessions["alpha-c2"], fx.sessions["alpha-c1"]))
        fx._con.commit()
        self.ok(self.open(1, self.members("alpha-c1")))
        self.assertEqual(self.names(1), ["c1.png", "c2.png"])
        refs = self.references(1, self.by_name(1, "c2.png")["assetId"])
        self.assertEqual((refs[0]["sessionId"], refs[0]["agentRole"]), (fx.sessions["alpha-c1"], "subagent"))
        self.assertEqual(self.ok(self.call("sessions", 1))["items"][0]["agentChildren"], 1)

    def test_selection_side_chat_is_not_aggregated(self):
        fx = self.fx
        fx.upload("alpha-sidechat", "side-upload", "side.png", self.fxm.tiny_png(6, 6), mime="image/png")
        fx._con.commit()
        self.ok(self.open(1, self.members("alpha-main")))
        self.assertNotIn("side.png", self.names(1))
        self.ok(self.open(2, self.members("alpha-sidechat")))
        self.assertEqual(self.names(2), ["side.png"])
        self.assertNotIn("agentRole", self.references(2, self.by_name(2, "side.png")["assetId"])[0])

    def test_excluded_children_are_not_aggregated(self):
        fx = self.fx
        root = fx.sessions["alpha-main"]
        fx.session("alpha-child-deleted", task_type="subagent_child", parent=root, id_form="subagent",
                   time_deleted=1790000600000)
        fx.upload("alpha-child-deleted", "deleted-child-upload", "deleted-child.png", self.fxm.tiny_png(3, 9), mime="image/png")
        fx.session("alpha-child-remote", task_type="subagent_child", parent=root, id_form="subagent")
        fx.upload("alpha-child-remote", "remote-child-upload", "remote-child.png", self.fxm.tiny_png(3, 8), mime="image/png")
        mark_remote(fx, "alpha-child-remote")
        fx.session("alpha-child-purging", task_type="subagent_child", parent=root, id_form="subagent")
        fx.upload("alpha-child-purging", "purging-child-upload", "purging-child.png", self.fxm.tiny_png(3, 7), mime="image/png")
        mark_purging(fx, "alpha-child-purging")
        fx._con.commit()
        self.ok(self.open(1, self.members("alpha-main")))
        names = self.names(1)
        for name in ("deleted-child.png", "remote-child.png", "purging-child.png"):
            self.assertNotIn(name, names)
        self.assertIn("child.png", names)
        self.assertEqual(self.ok(self.call("sessions", 1))["items"][0]["agentChildren"], 1)


class ForkBindingTests(_ScopeCase):
    def test_inherited_reference_and_artifact_session_binding(self):
        fx = self.fx
        self.ok(self.open(1, self.members("alpha-main", "alpha-fork")))
        fork_refs = [ref for item in self.items(1) for ref in self.references(1, item["assetId"])
                     if ref["sessionId"] == fx.sessions["alpha-fork"]]
        self.assertEqual(len(fork_refs), 1)
        self.assertIs(fork_refs[0]["inherited"], True)
        self.assertNotIn("agentRole", fork_refs[0])
        # 父会话也在授权集合里：继承的那条引用本身可用（artifact 的会话绑定认 forkOrigin.sessionId）
        self.assertEqual((fork_refs[0]["availability"], fork_refs[0].get("availabilityReason")),
                         ("available", None))
        detail = self.ok(self.call("detail", 1, assetId=fork_refs[0]["assetId"]))["asset"]
        self.assertEqual((detail["referenceCount"], detail["availability"]), (2, "available"))
        # 父会话不在授权集合里：继承来的 artifact 不去别的会话目录找
        self.ok(self.open(2, self.members("alpha-fork")))
        self.assertEqual(len(self.items(2)), 1)
        detail = self.ok(self.call("detail", 2, assetId=self.items(2)[0]["assetId"]))["asset"]
        self.assertEqual((detail["availability"], detail["availabilityReason"], detail["hasContent"]),
                         ("missing", "session_mismatch", False))
        self.assertEqual(self.payload(self.ok(self.call("content", 2, assetId=detail["assetId"], mode="thumbnail"))),
                         {"state": "artifact_missing", "reason": "session_mismatch", "mode": "thumbnail"})
        self.assertError(self.call("locator", 2, assetId=detail["assetId"]), "artifact_missing", "session_mismatch")

    def test_artifact_of_another_session_is_missing_even_when_the_file_exists(self):
        fx = self.fx
        uri = fx.uris["paste-a"]                    # alpha-main 的 artifact，文件确实在盘上
        fx.message("alpha-formats", [("file", file_part(uri, "foreign.png"))])
        fx._con.commit()
        self.ok(self.open(1, self.members("alpha-formats")))
        foreign = self.by_name(1, "foreign.png")
        self.assertEqual((foreign["availability"], foreign["availabilityReason"]), ("missing", "session_mismatch"))
        self.assertEqual(self.payload(self.ok(self.call("content", 1, assetId=foreign["assetId"], mode="thumbnail"))),
                         {"state": "artifact_missing", "reason": "session_mismatch", "mode": "thumbnail"})
        self.assertError(self.call("locator", 1, assetId=foreign["assetId"]), "artifact_missing", "session_mismatch")
        # 父会话也在范围里：实体按 alpha-main 自己的副本可用，alpha-formats 那条引用仍是 session_mismatch
        self.ok(self.open(2, self.members("alpha-formats", "alpha-main")))
        merged = [item for item in self.items(2) if item["referenceCount"] == 2
                  and item["storageKind"] == "artifact" and item["name"].startswith("image-")]
        self.assertEqual(len(merged), 1)
        refs = {(ref["sessionId"], ref["availability"], ref.get("availabilityReason")) for ref in
                self.references(2, merged[0]["assetId"])}
        self.assertEqual(refs, {(fx.sessions["alpha-formats"], "missing", "session_mismatch"),
                                (fx.sessions["alpha-main"], "available", None)})
        self.assertEqual(self.ok(self.call("content", 2, assetId=merged[0]["assetId"], mode="thumbnail"))["state"], "ok")

    def test_fork_origin_must_match_the_artifact_session(self):
        fx = self.fx
        uri = fx.uris["paste-a"]                    # URI 会话是 alpha-main，forkOrigin 却写成 alpha-formats
        fx.message("alpha-fork", [("file", file_part(uri))],
                   fork_origin={"messageId": "msg_synthetic", "sessionId": fx.sessions["alpha-formats"]})
        fx._con.commit()
        self.ok(self.open(1, self.members("alpha-fork", "alpha-formats")))
        mismatched = [item for item in self.items(1) if item.get("availabilityReason") == "session_mismatch"]
        self.assertEqual(len(mismatched), 1)
        detail = self.ok(self.call("detail", 1, assetId=mismatched[0]["assetId"]))["asset"]
        self.assertEqual((detail["availability"], detail["availabilityReason"]), ("missing", "session_mismatch"))
        ref = self.references(1, detail["assetId"])[0]
        self.assertEqual((ref["sessionId"], ref["inherited"]), (fx.sessions["alpha-fork"], True))
        self.assertEqual(self.payload(self.ok(self.call("content", 1, assetId=detail["assetId"], mode="image"))),
                         {"state": "artifact_missing", "reason": "session_mismatch", "mode": "image"})


class MemberValidationTests(_ScopeCase):
    def test_rejects_path_fields_and_malformed_members(self):
        base = self.members("alpha-main")[0]
        cases = [
            (dict(base, path="/etc/passwd"), "unknown_key"),
            (dict(base, directory="/synthetic"), "unknown_key"),
            (dict(base, artifactUri="zcode-artifact://sess_x/tool-result-y"), "unknown_key"),
            (dict(base, sessionId="../sess_x"), "bad_session_id"),
            (dict(base, sessionId="sess_' or 1=1 --"), "bad_session_id"),
            (dict(base, sessionId="sess_" + "a" * 200), "bad_session_id"),
            (dict(base, sessionId="sess_alpha-main\n"), "bad_session_id"),
            (dict(base, sessionId=42), "bad_session_id"),
            (dict(base, archived="false"), "bad_archived"),
            (dict(base, archived=1), "bad_archived"),
            (dict(base, title=5), "bad_title"),
            (dict(base, updatedAt=-1), "bad_updated_at"),
            (dict(base, updatedAt="1790000000000"), "bad_updated_at"),
            (dict(base, updatedAt=True), "bad_updated_at"),
            (dict(base, status=["idle"]), "bad_status"),
            ("sess_alpha-main", "bad_member"),
        ]
        for member, reason in cases:
            label = member if isinstance(member, str) else sorted(set(member) - set(base))
            with self.subTest(reason=reason, field=label):
                self.assertError(self.open(1, [member]), "invalid_input", reason)
        self.assertError(self.open(1, [base, base]), "invalid_input", "duplicate_session")
        crowd = [{"sessionId": "sess_%05d" % index, "title": "t", "archived": False} for index in range(20001)]
        self.assertError(self.open(1, crowd), "invalid_input", "bad_sessions")
        # 全部被拒之后仍未登记任何范围
        self.assertError(self.call("list", 1), "scope_unbound", "no_scope")
        self.ok(self.open(1, self.members("alpha-main")))

    def test_member_text_is_optional_bounded_and_cleaned(self):
        bare = {"sessionId": self.fx.sessions["alpha-main"], "archived": False}
        titled = {"sessionId": self.fx.sessions["alpha-formats"], "archived": False,
                  "title": "  t \x00i\x1b[31m tle  " + "x" * 600}
        self.ok(self.open(1, [bare, titled]))
        sessions = {s["title"]: s for s in self.ok(self.call("sessions", 1))["items"]}
        self.assertEqual(len(sessions), 2)
        cleaned = self.aq._clean_text(titled["title"], 512)
        self.assertEqual(len(cleaned), 512)
        self.assertEqual([ch for ch in cleaned if ord(ch) < 32 or ord(ch) == 127], [])
        self.assertIn(cleaned, sessions)
        self.assertIn("", sessions)

    def test_rejects_non_local_hosts_and_malformed_scopes(self):
        session_id = self.fx.sessions["alpha-main"]
        cases = [
            ({"kind": "project", "host": "zcode", "hostId": "ssh-box", "projectId": "p"}, "remote_unsupported", "not_local_host"),
            ({"kind": "project", "host": "workbuddy", "hostId": "local", "projectId": "p"}, "remote_unsupported", "not_local_host"),
            ({"kind": "folder", "host": "zcode", "hostId": "local", "projectId": "p"}, "invalid_input", "bad_scope_kind"),
            ({"kind": "project", "host": "zcode", "hostId": "local"}, "invalid_input", "scope_missing_field"),
            ({"kind": "project", "host": "zcode", "hostId": "local", "projectId": "p", "path": "/x"}, "invalid_input", "unknown_key"),
            ({"kind": "project", "host": "zcode", "hostId": "local", "projectId": "x" * 201}, "invalid_input", "bad_project_id"),
            ({"kind": "project", "host": "zcode", "hostId": "local", "projectId": 7}, "invalid_input", "bad_project_id"),
            ({"kind": "project", "host": "zcode", "hostId": "local", "projectId": "prj\x00alpha"},
             "invalid_input", "bad_project_id"),
            ({"kind": "project", "host": "zcode", "hostId": "local", "projectId": "prj\nalpha"},
             "invalid_input", "bad_project_id"),
            ({"kind": "project", "host": "zcode", "hostId": "local", "projectId": "prj\ud800alpha"},
             "invalid_input", "bad_project_id"),
            ({"kind": "session", "host": "zcode", "hostId": "local", "sessionId": session_id, "workspaceKey": "ws\x1bk"},
             "invalid_input", "bad_workspace_key"),
            ({"kind": "session", "host": "zcode", "hostId": "local", "sessionId": session_id}, "invalid_input", "scope_missing_field"),
            ({"kind": "session", "host": "zcode", "hostId": "local", "sessionId": "../x", "workspaceKey": "k"},
             "invalid_input", "bad_session_id"),
            ({"kind": "session", "host": "zcode", "hostId": "local", "sessionId": session_id, "workspaceKey": "k"},
             "invalid_input", "session_scope_members"),
            (["project"], "invalid_input", "bad_scope"),
        ]
        for scope, code, reason in cases:
            with self.subTest(scope=scope):
                self.assertError(self.open(1, [], scope=scope), code, reason)
        self.assertError(self.call("list", 1), "scope_unbound", "no_scope")
        # 会话范围的成员必须恰好一条且就是 scope.sessionId
        scope = {"kind": "session", "host": "zcode", "hostId": "local", "sessionId": session_id, "workspaceKey": "k"}
        other = {"sessionId": self.fx.sessions["alpha-formats"], "title": "t", "archived": False}
        self.assertError(self.open(1, [other], scope=scope), "invalid_input", "session_scope_member_mismatch")
        self.assertError(self.open(1, [other, dict(other, sessionId=session_id)], scope=scope),
                         "invalid_input", "session_scope_members")

    def test_session_ids_are_matched_exactly(self):
        """id 里的 `.` `-` 是正则与 LIKE 的元字符：三条只差大小写或后缀的会话必须各归各。"""
        fx = self.fx
        for index, (name, session_id) in enumerate((("exact", "sess_exact.a-b_c"), ("suffix", "sess_exact.a-b_c2"),
                                                    ("upper", "sess_EXACT.A-B_C"))):
            register_session(fx, "alpha-" + name, session_id)
            fx.upload("alpha-" + name, "exact-upload", name + ".png", self.fxm.tiny_png(2, 2 + index), mime="image/png")
        fx._con.commit()
        for generation, (name, session_id) in enumerate((("exact", "sess_exact.a-b_c"), ("suffix", "sess_exact.a-b_c2"),
                                                         ("upper", "sess_EXACT.A-B_C")), start=1):
            self.ok(self.open(generation, self.members("alpha-" + name)))
            self.assertEqual(self.names(generation), [name + ".png"])
            self.assertEqual([ref["sessionId"] for ref in self.references(generation, self.by_name(generation, name + ".png")["assetId"])],
                             [session_id])


class ReadOnlyTests(_ScopeCase):
    def _tree(self):
        return sorted(str(path.relative_to(self.tmp.name)) for path in Path(self.tmp.name).rglob("*"))

    @contextmanager
    def tracked_connections(self):
        """包住严格只读工厂，记下被测模块打开的每条连接，退出时逐条核对已关闭。"""
        opened = []
        factory = self.aq.zusage._open_ro_strict

        def tracking(path, probe):
            con = factory(path, probe)
            opened.append(con)
            return con

        with mock.patch.object(self.aq.zusage, "_open_ro_strict", tracking):
            yield opened
        for con in opened:
            with self.assertRaises(sqlite3.ProgrammingError):
                con.execute("select 1")

    def test_database_is_opened_read_only_and_left_untouched(self):
        self.fx._con.commit()
        before = (self._tree(), self.fx.db_path.read_bytes())
        with self.tracked_connections() as opened:
            self.ok(self.open(1, self.members("alpha-main", "alpha-formats")))
            self.ok(self.call("list", 1))
            for mode in ("text", "metadata"):
                self.ok(self.call("content", 1, assetId=self.by_name(1, "small.txt")["assetId"], mode=mode))
            self.assertGreater(len(opened), 0)
        self.assertEqual((self._tree(), self.fx.db_path.read_bytes()), before)

    def test_connections_are_query_only(self):
        self.assertIsNone(self.worker.index)
        self.ok(self.open(1, self.members("alpha-main")))
        con, _schema = self.worker.index._connect()
        try:
            self.assertEqual(con.execute("pragma query_only").fetchone()[0], 1)
            with self.assertRaises(sqlite3.OperationalError):
                con.execute("create table should_fail (x)")
        finally:
            con.close()

    def test_database_path_with_reserved_characters_opens_the_target(self):
        with tempfile.TemporaryDirectory(prefix="zusage-assets-reserved-") as outer:
            root = Path(outer) / "d#ir 100% 中文 'q'"
            root.mkdir()
            fx = self.fxm.build_default(root)
            try:
                fx.upload("alpha-main", "reserved-upload", "reserved.png", self.fxm.tiny_png(2, 2), mime="image/png")
                fx._con.commit()
                before = sorted(str(path) for path in Path(outer).rglob("*"))
                worker = self.aq.Worker(db_path=lambda: fx.db_path, artifact_root=str(fx.artifacts_dir),
                                        home=str(fx.home), env={})
                response = worker.handle({"id": 1, "op": "open_scope", "generation": 1, "scope": dict(PROJECT_ALPHA),
                                          "sessions": [{"sessionId": fx.sessions["alpha-main"], "title": "t", "archived": False}]})
                self.assertTrue(response["ok"], response)
                names = [item["name"] for item in worker.handle({"id": 2, "op": "list", "generation": 1})["items"]]
                self.assertIn("reserved.png", names)
                self.assertEqual(sorted(str(path) for path in Path(outer).rglob("*")), before)
                self.assertEqual([entry.name for entry in (root / "home" / ".zcode" / "cli" / "db").iterdir()],
                                 ["db.sqlite"])
            finally:
                fx.close()


if __name__ == "__main__":
    unittest.main()
