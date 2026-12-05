# -*- coding: utf-8 -*-
"""图表费用对账与时间桶边界，使用隔离数据。"""
import unittest
import importlib.util
import random
from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import time
from unittest.mock import patch

import zusage
from tests.test_usage_detail import fresh_con, add_session, add_row, add_turn, run_query, NOW, _SCHEMA


def row(**changes):
    result = {"completed_at": 1700000000000, "model_id": "m", "provider_id": "p",
              "agent": "a", "query_source": "other", "input_tokens": 100, "output_tokens": 0,
              "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0,
              "computed_total_tokens": 100}
    result.update(changes)
    return result


def cost(model, provider, inp, out, cr, cw):
    return {"total": round(max(0, inp - cr - cw) * 0.001 / 1e6, 8), "tier": "exact"}


RATES = {"input": 0.001, "output": 0.0, "cache_read": 0.0, "cache_write": 0.0}


class ChartCostBoundTests(unittest.TestCase):
    def aggregate(self, rows):
        status = {}
        with patch.object(zusage, "_ud_group_cost", side_effect=cost), \
             patch.object(zusage._pricing, "lookup", return_value=RATES):
            items = zusage._ud_chart_aggregate(rows, frozenset(), "day", cost_status=status)
        return items, status

    def test_mismatch_disables_all_costs(self):
        items, status = self.aggregate([row(input_tokens=0, cache_read_input_tokens=100),
                                        row(agent="b", input_tokens=100),
                                        row(model_id="other")])
        self.assertEqual(status, {"costAvailable": False, "costReason": "cost_mismatch"})
        self.assertTrue(all("costEstUsd" not in item for item in items))

    def test_missing_field_or_pricing_disables_all_costs(self):
        items, status = self.aggregate([row(), row(agent="b", input_tokens=None)])
        self.assertEqual(status["costReason"], "missing_data")
        self.assertTrue(all("costEstUsd" not in item for item in items))
        status = {}
        with patch.object(zusage, "_ud_group_cost", return_value=None):
            items = zusage._ud_chart_aggregate([row()], frozenset(), "day", cost_status=status)
        self.assertFalse(status["costAvailable"])
        self.assertEqual(status["costReason"], "missing_data")
        self.assertNotIn("costEstUsd", items[0])

    def test_reconciles_per_provider_and_eight_decimal_rounding(self):
        items, status = self.aggregate([row(input_tokens=0, cache_read_input_tokens=100),
                                        row(provider_id="other", input_tokens=100)])
        self.assertTrue(status["costAvailable"])
        self.assertEqual(len(items), 2)
        # 两个桶各自舍入 0.000000006 为 0.00000001，整体为 0.00000001。
        items, status = self.aggregate([row(input_tokens=6), row(agent="b", input_tokens=6)])
        self.assertTrue(status["costAvailable"])
        self.assertEqual(sorted(item["costEstUsd"] for item in items), [0.0, 0.00000001])

    def test_positive_and_negative_remainders_are_deterministic_and_nonnegative(self):
        for tokens, expected in ((4, {"a": 0.00000001, "b": 0.0, "zero": 0.0}),
                                 (6, {"a": 0.0, "b": 0.00000001, "zero": 0.0})):
            rows = [row(agent="b", input_tokens=tokens), row(agent="a", input_tokens=tokens),
                    row(agent="zero", input_tokens=0)]
            for sequence in (rows, list(reversed(rows))):
                with self.subTest(tokens=tokens, reversed=sequence is not rows):
                    items, status = self.aggregate(sequence)
                    self.assertTrue(status["costAvailable"])
                    self.assertEqual({item["agent"]: item["costEstUsd"] for item in items}, expected)
                    self.assertTrue(all(item["costEstUsd"] >= 0 for item in items))

    def test_opposite_rounding_errors_cannot_cancel_between_models_or_providers(self):
        rows = [row(model_id="one", provider_id="p", agent="a", input_tokens=4),
                row(model_id="one", provider_id="p", agent="b", input_tokens=4),
                row(model_id="two", provider_id="q", agent="a", input_tokens=6),
                row(model_id="two", provider_id="q", agent="b", input_tokens=6)]
        items, status = self.aggregate(rows)
        self.assertTrue(status["costAvailable"])
        sums = {}
        for item in items:
            key = (item["modelId"], item["providerId"])
            sums[key] = round(sums.get(key, 0) + item["costEstUsd"], 8)
        self.assertEqual(sums, {("one", "p"): 0.00000001, ("two", "q"): 0.00000001})

    def test_noninteger_and_unsafe_token_fields_disable_cost(self):
        for field, value in (("input_tokens", 6.0), ("input_tokens", True),
                             ("output_tokens", 1.5), ("cache_read_input_tokens", 2.0),
                             ("cache_creation_input_tokens", 1.0), ("input_tokens", 1 << 53)):
            with self.subTest(field=field, value=value):
                items, status = self.aggregate([row(**{field: value})])
                self.assertFalse(status["costAvailable"])
                self.assertNotIn("costEstUsd", items[0])

    def test_nonlinear_clamping_does_not_hide_behind_equal_rounded_amounts(self):
        # 即使 input 牌价为零导致两侧金额同为 0，扣缓存前后的真实分量仍不相等。
        zero_rates = dict(RATES, input=0.0)
        def zero_cost(*_args):
            return {"total": 0.0, "tier": "exact"}
        status = {}
        with patch.object(zusage, "_ud_group_cost", side_effect=zero_cost), \
             patch.object(zusage._pricing, "lookup", return_value=zero_rates):
            items = zusage._ud_chart_aggregate([row(input_tokens=0, cache_read_input_tokens=100),
                                               row(agent="b", input_tokens=100)],
                                              frozenset(), "day", cost_status=status)
        self.assertEqual(status["costReason"], "cost_mismatch")
        self.assertTrue(all("costEstUsd" not in item for item in items))

    def test_null_and_empty_identities_follow_original_model_costs(self):
        for field in ("model", "provider"):
            with self.subTest(field=field):
                con = fresh_con()
                self.addCleanup(con.close)
                add_session(con, "s1")
                pairs = [(None, "p"), ("", "p")] if field == "model" else [("m", None), ("m", "")]
                for i, (model, provider) in enumerate(pairs):
                    add_row(con, str(i), "s1", model=model, provider=provider, completed=NOW - 1000,
                            inp=6, out=0, cr=0, cw=0)
                with patch.object(zusage._pricing, "lookup", return_value=RATES):
                    models, card = zusage._session_models_cost(con, "s1")
                    result = run_query(con, {"view": "chart", "scope": {"kind": "session", "sessionId": "s1"}})
                self.assertEqual(card, 0.00000002)
                if field == "model":
                    self.assertEqual(models[0]["cost_usd"], 0.0)
                    self.assertFalse(result["meta"]["costAvailable"])
                    self.assertEqual(result["meta"]["costReason"], "cost_mismatch")
                    self.assertNotIn("costEstUsd", result["items"][0])
                else:
                    self.assertTrue(result["meta"]["costAvailable"])
                    self.assertEqual(result["items"][0]["costEstUsd"], card)

    def test_ui_lab_session_chart_recovers_27_request_cost(self):
        path = Path(__file__).resolve().parents[1] / "scripts" / "ui_lab_build.py"
        spec = importlib.util.spec_from_file_location("chart_cost_ui_lab", path)
        lab = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(lab)
        with tempfile.TemporaryDirectory(prefix="chart-cost-fixture-") as temp:
            db = Path(temp) / "db.sqlite"
            lab.make_db(str(db), "normal")
            with closing(sqlite3.connect(str(db))) as con:
                con.row_factory = sqlite3.Row
                card = zusage._session_models_cost(con, lab.MAIN_SID)[1]
                with patch.object(zusage.time, "time", return_value=lab.FIXED_NOW.timestamp()):
                    result = run_query(con, {"view": "chart", "scope": {
                        "kind": "session", "sessionId": lab.MAIN_SID}})
            self.assertEqual(sum(item["requests"] for item in result["items"]), 27)
            self.assertTrue(result["meta"]["costAvailable"])
            self.assertEqual(round(sum(item["costEstUsd"] for item in result["items"]), 8), card)
            self.assertTrue(all(isinstance(item.get("costUnits"), str) for item in result["items"]))

    def test_integer_unit_reconciliation_rejects_mismatches_and_nonfinite_values(self):
        def items():
            return [{"modelId": "m1", "costEstUsd": 0.1}, {"modelId": "m2", "costEstUsd": 0.2}]
        valid = items()
        self.assertTrue(zusage._ud_chart_cost_units(valid, (0.3, {"m1": 0.1, "m2": 0.2})))
        self.assertEqual([item["costUnits"] for item in valid], ["10000000", "20000000"])
        for original in ((0.30000001, {"m1": 0.1, "m2": 0.2}),
                         (0.3, {"m1": 0.10000001, "m2": 0.19999999})):
            candidate = items()
            self.assertFalse(zusage._ud_chart_cost_units(candidate, original))
            self.assertTrue(all("costUnits" not in item for item in candidate))
        for amount in (None, float("inf"), -1, 0.000000001):
            candidate = [{"modelId": "m", "costEstUsd": amount}]
            self.assertFalse(zusage._ud_chart_cost_units(candidate, (0, {"m": 0})))
            self.assertNotIn("costUnits", candidate[0])
        huge = [{"modelId": "m", "costEstUsd": 1e100}]
        self.assertTrue(zusage._ud_chart_cost_units(huge, (1e100, {"m": 1e100})))
        self.assertEqual(huge[0]["costUnits"], "1" + "0" * 108)

    def test_many_models_emit_units_equal_to_the_original_card(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        rng = random.Random(216)
        for i in range(1500):
            add_row(con, str(i), "s1", model="m%04d" % i, provider="p", completed=NOW - 1000,
                    inp=1000000000 + rng.randrange(1000000), out=0, cr=0, cw=0)
        rates = {"input": 1.0, "output": 0.0, "cache_read": 0.0, "cache_write": 0.0}
        with patch.object(zusage._pricing, "lookup", return_value=rates):
            card = zusage._session_models_cost(con, "s1")[1]
            result = run_query(con, {"view": "chart", "scope": {"kind": "session", "sessionId": "s1"}})
        self.assertTrue(result["meta"]["costAvailable"])
        self.assertEqual(card, 1500738.144249)
        self.assertEqual(sum(int(item["costUnits"]) for item in result["items"]), 150073814424900)

    def test_integer_mismatch_suppresses_all_chart_cost_fields(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        add_row(con, "r1", "s1", completed=NOW - 5000)
        with patch.object(zusage, "_ud_chart_cost_units", return_value=False):
            result = run_query(con, {"view": "chart", "scope": {"kind": "session", "sessionId": "s1"}})
        self.assertFalse(result["meta"]["costAvailable"])
        self.assertEqual(result["meta"]["costReason"], "cost_mismatch")
        self.assertTrue(all("costEstUsd" not in item and "costUnits" not in item for item in result["items"]))

    def test_367th_bucket_stops_consumption(self):
        consumed = []
        def rows():
            for i in range(1000):
                consumed.append(i)
                yield row(completed_at=1700000000000 + i * 86400000)
        with patch.object(zusage, "_ud_group_cost", side_effect=cost):
            result = zusage._ud_chart_aggregate(rows(), frozenset(), "day")
            self.assertIsNone(result)
            self.assertEqual(len(consumed), 367)
            self.assertEqual(len(zusage._ud_chart_aggregate(
                (row(completed_at=1700000000000 + i * 86400000) for i in range(366)),
                frozenset(), "day")), 366)

    def test_query_exposes_cost_status(self):
        con = fresh_con()
        self.addCleanup(con.close)
        add_session(con, "s1")
        add_row(con, "r1", "s1", completed=NOW - 5000)
        with patch.object(zusage, "_ud_group_cost", return_value=None):
            result = run_query(con, {"view": "chart", "scope": {"kind": "session", "sessionId": "s1"}})
        self.assertEqual(result["meta"]["costReason"], "missing_data")
        self.assertFalse(result["meta"]["costAvailable"])
        self.assertNotIn("costEstUsd", result["items"][0])

    def test_case_variants_use_the_selected_cards_cost_basis(self):
        rows = [row(model_id="GLM", input_tokens=6),
                row(model_id="glm", input_tokens=6)]
        for kind, available in (("turn", True), ("session", True),
                                ("today", False), ("all_projects", True)):
            status = {}
            with patch.object(zusage, "_ud_group_cost", side_effect=cost), \
                 patch.object(zusage._pricing, "lookup", return_value=RATES):
                items = zusage._ud_chart_aggregate(rows, frozenset(), "day", cost_kind=kind,
                                                   cost_status=status)
            self.assertEqual(len(items), 1)
            self.assertEqual(items[0]["modelId"], "GLM")
            self.assertEqual(status["costAvailable"], available, kind)
            if not available:
                self.assertEqual(status["costReason"], "cost_mismatch")
                self.assertNotIn("costEstUsd", items[0])

    def test_project_500_session_cost_rounding_is_reconciled(self):
        rows = [row(session_id="first", input_tokens=6),
                row(session_id="later", input_tokens=6)]
        status = {}
        with patch.object(zusage, "_ud_group_cost", side_effect=cost), \
             patch.object(zusage._pricing, "lookup", return_value=RATES):
            items = zusage._ud_chart_aggregate(rows, frozenset(), "day", cost_kind="project",
                                               project_chunks={"first": 0, "later": 1},
                                               cost_status=status)
        self.assertTrue(status["costAvailable"])
        self.assertEqual(items[0]["costEstUsd"], 0.00000002)
        with patch.object(zusage, "_ud_group_cost", side_effect=cost), \
             patch.object(zusage._pricing, "lookup", return_value=RATES):
            items = zusage._ud_chart_aggregate(rows, frozenset(), "day", cost_kind="project",
                                               project_chunks={"first": 0, "later": 0},
                                               cost_status=status)
        self.assertTrue(status["costAvailable"])
        self.assertIn("costEstUsd", items[0])

    def test_project_query_matches_original_500_session_partition(self):
        con = fresh_con()
        con.row_factory = sqlite3.Row
        self.addCleanup(con.close)
        for i in range(501):
            sid = "s%03d" % i
            add_session(con, sid)
            add_row(con, "r%03d" % i, sid, model="m", provider="p", completed=NOW - 1000,
                    inp=6 if i in (0, 500) else 0, out=0, cr=0, cw=0)

        def reference_merge(groups):
            amounts = {}
            total = 0
            for model, provider, inp, out, cr, cw in groups:
                amount = cost(model, provider, inp, out, cr, cw)["total"]
                amounts[model] = round(amounts.get(model, 0) + amount, 8)
                total += amount
            return round(total, 8), amounts

        with patch.object(zusage, "_ud_group_cost", side_effect=cost), \
             patch.object(zusage._pricing, "lookup", return_value=RATES), \
             patch.object(zusage._pricing, "merge_model_costs", side_effect=reference_merge):
            card_cost = zusage._project_usage(con, "s000")["cost_usd"]
            result = run_query(con, {"view": "chart", "scope": {
                "kind": "project", "directory": "/proj", "projectId": "proj"}})
        self.assertEqual(card_cost, 0.00000002)
        self.assertTrue(result["meta"]["costAvailable"])
        self.assertEqual(result["items"][0]["costEstUsd"], card_cost)

    def test_available_cost_matches_real_card_calculations(self):
        con = fresh_con()
        con.row_factory = sqlite3.Row
        self.addCleanup(con.close)
        add_session(con, "s1")
        add_row(con, "r1", "s1", model="glm-5.3", provider="zhipu", completed=NOW - 1,
                inp=1000000, out=100000, cr=100000, cw=0)
        cases = [
            ({"kind": "turn", "sessionId": "s1", "chartTurnId": "t1"},
             zusage._scope_models_cost(con, "session_id=? and turn_id=?", ("s1", "t1"))[1]),
            ({"kind": "session", "sessionId": "s1"}, zusage._session_models_cost(con, "s1")[1]),
            ({"kind": "project", "projectId": "proj", "directory": "/proj"},
             zusage._project_usage(con, "s1")["cost_usd"]),
            ({"kind": "all_projects"}, zusage._all_projects_usage(con)["cost_usd"]),
        ]
        local = time.localtime(NOW / 1000)
        start = int(time.mktime((local.tm_year, local.tm_mon, local.tm_mday, 0, 0, 0, 0, 0, -1))) * 1000
        if NOW - 1 >= start:
            cases.append(({"kind": "today"},
                          zusage._scope_models_cost(con, "completed_at>=? and completed_at<?", (start, NOW))[1]))
        for scope, expected in cases:
            with self.subTest(scope=scope["kind"]):
                result = run_query(con, {"view": "chart", "scope": scope})
                self.assertTrue(result["meta"]["costAvailable"])
                self.assertAlmostEqual(sum(item["costEstUsd"] for item in result["items"]), expected, places=8)

    def test_float_card_total_mismatch_is_not_hidden_by_integer_pair_sum(self):
        con = fresh_con()
        con.row_factory = sqlite3.Row
        self.addCleanup(con.close)
        add_session(con, "s1")
        add_turn(con, "s1", "t1", NOW - 1)
        base = "abcdefghij"
        for i in range(1000):
            model = "".join(c.upper() if i & (1 << j) else c for j, c in enumerate(base))
            add_row(con, str(i), "s1", turn="t1", model=model, provider="p", completed=NOW - 1,
                    inp=1000123457, out=0, cr=0, cw=0)
        rates = {"input": 1.0, "output": 0.0, "cache_read": 0.0, "cache_write": 0.0}
        with patch.object(zusage._pricing, "lookup", return_value=rates), \
             patch.object(zusage.time, "time", return_value=NOW / 1000):
            card = zusage._session_models_cost(con, "s1")[1]
            self.assertEqual(card, 1000123.45700001)
            scopes = ({"kind": "turn", "sessionId": "s1", "chartTurnId": "t1"},
                      {"kind": "session", "sessionId": "s1"},
                      {"kind": "today"},
                      {"kind": "project", "directory": "/proj", "projectId": "proj"})
            for scope in scopes:
                with self.subTest(scope=scope["kind"]):
                    chart = run_query(con, {"view": "chart", "scope": scope})
                    self.assertFalse(chart["meta"]["costAvailable"])
                    self.assertEqual(chart["meta"]["costReason"], "cost_mismatch")
                    self.assertTrue(all("costEstUsd" not in item for item in chart["items"]))
            all_card = zusage._all_projects_usage(con)["cost_usd"]
            all_chart = run_query(con, {"view": "chart", "scope": {"kind": "all_projects"}})
            self.assertTrue(all_chart["meta"]["costAvailable"])
            self.assertEqual(round(sum(item["costEstUsd"] for item in all_chart["items"]), 8), all_card)

    def test_equal_totals_cannot_hide_opposite_per_model_float_errors(self):
        con = fresh_con()
        con.row_factory = sqlite3.Row
        self.addCleanup(con.close)
        add_session(con, "s1")
        add_turn(con, "s1", "t1", NOW - 1)
        base = "abcdefghij"
        for prefix, tokens in (("a_", 99999998555), ("b_", 100000001528)):
            for i in range(400):
                variant = "".join(c.upper() if i & (1 << j) else c for j, c in enumerate(base))
                add_row(con, prefix + str(i), "s1", model=prefix + variant, provider="p",
                        completed=NOW - 1, inp=tokens, out=0, cr=0, cw=0)
        rates = {"input": 1.0, "output": 0.0, "cache_read": 0.0, "cache_write": 0.0}
        scopes = ({"kind": "turn", "sessionId": "s1", "chartTurnId": "t1"},
                  {"kind": "session", "sessionId": "s1"}, {"kind": "today"},
                  {"kind": "project", "directory": "/proj", "projectId": "proj"},
                  {"kind": "all_projects"})
        with patch.object(zusage._pricing, "lookup", return_value=rates), \
             patch.object(zusage.time, "time", return_value=NOW / 1000):
            models, total = zusage._session_models_cost(con, "s1")
            self.assertEqual(total, 80000000.0332)
            self.assertEqual({m["model"].lower(): m["cost_usd"] for m in models},
                             {"a_abcdefghij": 39999999.42199977,
                              "b_abcdefghij": 40000000.61120015})
            for scope in scopes:
                with self.subTest(scope=scope["kind"]):
                    chart = run_query(con, {"view": "chart", "scope": scope})
                    self.assertFalse(chart["meta"]["costAvailable"])
                    self.assertEqual(chart["meta"]["costReason"], "cost_mismatch")
                    self.assertTrue(all("costEstUsd" not in item for item in chart["items"]))

    def test_normal_multi_model_multi_provider_costs_match_each_card(self):
        con = fresh_con()
        con.row_factory = sqlite3.Row
        self.addCleanup(con.close)
        add_session(con, "s1")
        add_turn(con, "s1", "t1", NOW - 1)
        for i, (model, provider, tokens) in enumerate((
                ("Alpha", "one", 123456), ("alpha", "two", 234567),
                ("Beta", "one", 345678), ("beta", "two", 456789))):
            add_row(con, str(i), "s1", model=model, provider=provider, completed=NOW - 1,
                    inp=tokens, out=0, cr=0, cw=0)
        rates = {"input": 1.0, "output": 0.0, "cache_read": 0.0, "cache_write": 0.0}
        local = time.localtime(NOW / 1000)
        start = int(time.mktime((local.tm_year, local.tm_mon, local.tm_mday, 0, 0, 0, 0, 0, -1))) * 1000
        with patch.object(zusage._pricing, "lookup", return_value=rates), \
             patch.object(zusage.time, "time", return_value=NOW / 1000):
            project = zusage._project_usage(con, "s1", with_models=True)
            all_projects = zusage._all_projects_usage(con)
            cases = (
                ({"kind": "turn", "sessionId": "s1", "chartTurnId": "t1"},
                 zusage._scope_models_cost(con, "session_id=? and turn_id=?", ("s1", "t1"))),
                ({"kind": "session", "sessionId": "s1"}, zusage._session_models_cost(con, "s1")),
                ({"kind": "today"}, zusage._scope_models_cost(
                    con, "completed_at between ? and ?", (start, NOW))),
                ({"kind": "project", "directory": "/proj", "projectId": "proj"},
                 (project["models"], project["cost_usd"])),
                ({"kind": "all_projects"}, (all_projects["models"], all_projects["cost_usd"])),
            )
            for scope, (models, total) in cases:
                with self.subTest(scope=scope["kind"]):
                    chart = run_query(con, {"view": "chart", "scope": scope})
                    self.assertTrue(chart["meta"]["costAvailable"])
                    self.assertEqual(round(sum(item["costEstUsd"] for item in chart["items"]), 8), total)
                    grouped = {}
                    for item in chart["items"]:
                        key = item["modelId"].lower()
                        grouped[key] = grouped.get(key, 0.0) + item["costEstUsd"]
                    self.assertEqual({k: round(v, 8) for k, v in grouped.items()},
                                     {m["model"].lower(): m["cost_usd"] for m in models})

    def test_incremental_float_order_is_accepted_only_when_bound_proves_stability(self):
        self.assertTrue(zusage._ud_chart_order_safe([0.01, 0.02, 0.03]))
        self.assertFalse(zusage._ud_chart_order_safe([1000.1234567] * 1000))
        self.assertTrue(zusage._ud_chart_repeated_round_safe([0.01, 0.02, 0.03]))
        self.assertTrue(zusage._ud_chart_repeated_round_safe([100000000.0]))
        self.assertFalse(zusage._ud_chart_repeated_round_safe([20000000.0, 20000000.0]))

    def test_incremental_model_rounding_requires_its_own_proof(self):
        con = fresh_con()
        con.row_factory = sqlite3.Row
        self.addCleanup(con.close)
        add_session(con, "s1")
        for i, provider in enumerate(("one", "two")):
            add_row(con, str(i), "s1", model="m", provider=provider, completed=NOW - 1,
                    inp=15000000000000, out=0, cr=0, cw=0)
        rates = {"input": 1.0, "output": 0.0, "cache_read": 0.0, "cache_write": 0.0}
        self.assertTrue(zusage._ud_chart_order_safe([15000000.0, 15000000.0]))
        self.assertFalse(zusage._ud_chart_repeated_round_safe([15000000.0, 15000000.0]))
        with patch.object(zusage._pricing, "lookup", return_value=rates), \
             patch.object(zusage.time, "time", return_value=NOW / 1000):
            for scope, available in (({"kind": "session", "sessionId": "s1"}, True),
                                     ({"kind": "today"}, False),
                                     ({"kind": "all_projects"}, False)):
                with self.subTest(scope=scope["kind"]):
                    chart = run_query(con, {"view": "chart", "scope": scope})
                    self.assertEqual(chart["meta"]["costAvailable"], available)
                    if not available:
                        self.assertEqual(chart["meta"]["costReason"], "cost_mismatch")
                        self.assertTrue(all("costEstUsd" not in item for item in chart["items"]))

    def test_chart_and_card_recheck_share_the_same_read_snapshot(self):
        with tempfile.TemporaryDirectory(prefix="chart-snapshot-") as temp:
            db = Path(temp) / "db.sqlite"
            with closing(sqlite3.connect(str(db))) as reader, closing(sqlite3.connect(str(db))) as writer:
                reader.execute("PRAGMA journal_mode=WAL")
                reader.executescript(_SCHEMA)
                add_session(reader, "s1")
                add_row(reader, "before", "s1", completed=NOW - 2000)
                reader.commit()
                original = zusage._ud_chart_card_cost
                def write_before_recheck(*args):
                    add_row(writer, "after", "s1", completed=NOW - 1000, inp=9000)
                    writer.commit()
                    return original(*args)
                with patch.object(zusage, "_ud_chart_card_cost", side_effect=write_before_recheck):
                    result = run_query(reader, {"view": "chart", "scope": {"kind": "session", "sessionId": "s1"}})
                self.assertTrue(result["meta"]["costAvailable"])
                self.assertEqual(sum(item["requests"] for item in result["items"]), 1)
                self.assertFalse(reader.in_transaction)
                self.assertEqual(reader.execute("SELECT count(*) FROM model_usage").fetchone()[0], 2)


if __name__ == "__main__":
    unittest.main()
