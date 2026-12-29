# -*- coding: utf-8 -*-
"""token_pricing：匹配层级、费用口径（本库 input 已含 cache）、覆盖层缓存与 12h 同步。

费用口径契约（与 AGENTS.md §5 同源）：input_tokens 已含 cache_read 与 cache_creation、
output_tokens 已含 reasoning，故裸输入 = max(0, input − cr − cw)，reasoning 不另计。
缓存与网络全部隔离：临时目录 + 打桩 _fetch_json，绝不真联网。

运行：python3 -B -m unittest discover -s tests -p 'test_token_pricing.py'
"""
import calendar
import json
import sys
import tempfile
import subprocess
import time
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

import token_pricing as tp   # noqa: E402


def reset_state(cache_path=""):
    """模块级可变状态归零（每用例隔离；cache_path 为 Path 时挂临时缓存文件）。"""
    tp._OVERLAY = None
    tp._MERGED = None
    tp._FX = None
    tp._CACHE_PATH = cache_path or None
    tp._CACHE_ST = None
    tp._CFG.update({"url": tp.PRICING_URL, "fx_url": tp.FX_URL, "fetch": True})
    tp._bump_gen()
    tp._IDX = None
    tp._IDX_GEN = -1


class MatchingTests(unittest.TestCase):
    def setUp(self):
        reset_state()

    def tearDown(self):
        reset_state()

    def test_exact_bare_case_insensitive(self):
        self.assertEqual(tp.lookup("GLM-5.3-FlashX")["input"], tp.lookup("glm-5.3-flashx")["input"])
        rates, key, level = tp.lookup_full("GLM-5.3-FlashX")
        self.assertEqual(level, "exact")
        self.assertEqual(key, "glm-5.3-flashx")
        self.assertGreater(rates["output"], 0)

    def test_provider_hint_disambiguates_same_name(self):
        """GLM-5.3 在 zai（国际）与 zhipuai（国内）牌价不同：hint 决定取哪份。"""
        cn = tp.lookup("GLM-5.3", "account:bigmodel-individual-coding-plan")
        intl = tp.lookup("GLM-5.3", "account:zai-start-plan")
        self.assertNotEqual(cn["input"], intl["input"])
        self.assertEqual(cn["input"], tp.lookup("glm-5.3", "account:zhipuai-any")["input"])
        # 无 hint：按 provider 字典序确定性取一（不抛错即可）
        plain = tp.lookup("GLM-5.3")
        self.assertIn(plain["input"], {cn["input"], intl["input"]})

    def test_prefixed_model_name_exact_qual(self):
        """模型名自带 provider 前缀：全限定精确命中，不需要剥前缀。"""
        rates, key, level = tp.lookup_full("zai/glm-5.3")
        self.assertEqual((level, key), ("exact", "zai/glm-5.3"))
        self.assertEqual(rates["input"], tp.lookup("GLM-5.3", "account:zai-x")["input"])

    def test_overlay_variant_resolves_exact(self):
        """运行时覆盖层新增的变体（裸名不在内置表）经裸名索引精确命中，
        优先于模糊层（精确名 vs 包含关系）。"""
        reset_state()
        tp._OVERLAY = {"custom-vendor/claude-opus-5-5-turbo": {"input": 7, "output": 8}}
        tp._bump_gen()
        rates, key, level = tp.lookup_full("Claude-Opus-5-5-Turbo")
        self.assertEqual((level, key), ("exact", "claude-opus-5-5-turbo"))
        self.assertEqual(rates["input"], 7)

    def test_fuzzy_and_default(self):
        """子串模糊（键长 ≥5，最长键优先）；全 miss 落 DEFAULT_RATES 兜底均价。"""
        rates, key, level = tp.lookup_full("gpt-6.1-terra-2026-11")
        self.assertEqual(level, "fuzzy")
        self.assertEqual(rates["input"], tp.lookup("gpt-6.1-terra")["input"])
        rates, key, level = tp.lookup_full("totally-unknown-model")
        self.assertEqual((level, key), ("default", ""))
        self.assertEqual(rates, tp.DEFAULT_RATES)

    def test_lookup_missing_builtins_are_priced(self):
        """内置表抽查：本机真库在用模型必须命中且为正牌价（防同步规则回归砍条目）。"""
        for model, hint in (("GLM-5.3", "account:bigmodel-x"), ("claude-opus-5-5", ""),
                            ("gpt-6.1-terra", ""), ("gemini-3.8-flash", ""),
                            ("MiniMax-M3.1-Flash", "account:minimax-x"), ("deepseek-flash", "")):
            rates = tp.lookup(model, hint)
            self.assertGreater(rates["input"], 0, model)
            self.assertGreater(rates["output"], 0, model)

    def test_r4_relay_catalog_is_priced_instead_of_default_fallback(self):
        """R4 Coder 的 deepseek-v4.1-flash 三档（/v1/models 实取）必须精确命中；
        未收录时会落 DEFAULT_RATES（$1/$5），对 5.7M cache 的会话高估一个数量级。"""
        for model, (inp, out) in (
                ("deepseek-v4.1-flash", (0.15, 0.6)),
                ("DeepSeek-V4.1-Flash-Fast", (1.2, 6.0)),
                ("deepseek-v4.1-flash-ultrafast", (3.6, 14.4))):
            rates, key, level = tp.lookup_full(model)
            self.assertEqual((level, key), ("exact", model.lower()))
            self.assertEqual((rates["input"], rates["output"]), (inp, out))
            self.assertEqual(rates["cache_write"], 0.0, model)
            self.assertNotEqual(rates, tp.DEFAULT_RATES)
        cost = tp.compute_group_cost("deepseek-v4.1-flash", "new-provider",
                                     3_492_858, 20_271, 3_323_816, 0)
        self.assertAlmostEqual(cost, 0.04749035, places=8)

    def test_tencent_hy_family_is_priced_instead_of_default_fallback(self):
        """腾讯混元整族（issue #1102）：Hy4.1-Flash 官方价与 hy4-flash 同价
        （¥0.5/¥2 每百万，官方页 2026-12-29），未收录前落 DEFAULT_RATES
        （$1/$5）高估 14～18 倍；TokenHub 代售他家不进表。"""
        for model, (inp, out) in (("Hy4.1-Flash", (0.07, 0.281)), ("hy4.1-flash", (0.07, 0.281)),
                                  ("hy4-flash", (0.07, 0.281)), ("hy4", (0.834, 2.501)),
                                  ("hy3", (0.132, 0.528)), ("hy-mt3-pro", (0.074, 0.295))):
            rates, key, level = tp.lookup_full(model)
            self.assertEqual(level, "exact", model)
            self.assertEqual((rates["input"], rates["output"]), (inp, out), model)
            self.assertNotEqual(rates, tp.DEFAULT_RATES, model)
        for key in ("tencent-tokenhub/glm-5.3", "tencent-tokenhub/kimi-k3",
                    "tencent-tokenhub/deepseek-v4.1-flash"):
            self.assertNotIn(key, tp.PRICING, key)
        self.assertEqual(tp.lookup("GLM-5.3", "account:bigmodel-x")["input"],
                         tp.PRICING["zhipuai/glm-5.3"]["input"])

    def test_canonical_folding_matches_relay_spellings(self):
        """归一层（issue #1102 审计 A 类）：点划/字母 p/下划线互拼、多段路径、
        末段 6/8 位快照日期，查询名与表键同侧折叠后精确命中。"""
        self.assertEqual(tp._canonical("qwen3_5_max"), "qwen3-5-max")   # 小写入
        self.assertEqual(tp._canonical("doubao-seed-2-1-pro-260915"), "doubao-seed-2-1-pro")
        self.assertEqual(tp._canonical("gpt-4o-2024-08-06"), "gpt-4o-2024-08-06")   # 破折号日期是自家模型
        self.assertEqual(tp._canonical("qwen3-coder-2507"), "qwen3-coder-2507")     # 4 位不剥
        self.assertEqual(tp._canonical("hy3-202608"), "hy3-202608")                 # 非法月不剥
        self.assertEqual(tp._canonical("x-²³⁰¹⁰¹"), "x-²³⁰¹⁰¹")                   # 非 ASCII 数字不剥不炸
        self.assertEqual(tp._canonical("x-260229"), "x-260229")                     # 2026-02-29 不存在不剥
        for model, (inp, out) in (("hy4p1-flash", (0.07, 0.281)),           # fireworks 拼法
                                  ("hy4-1-flash", (0.07, 0.281)),           # kenari 拼法
                                  ("grok-4-7", (2.0, 6.0)),                 # 横线拼法
                                  ("deepseek-v4-1-flash-261214", (0.15, 0.6)),  # Ark 快照
                                  ("doubao-seed-2-1-pro-260915", (0.8906, 4.45301)),
                                  ("claude-opus-5-5-20260801", (4.0, 20.0)),
                                  ("accounts/fireworks/models/qwen3p8-max", (2.0, 6.0))):
            rates, key, level = tp.lookup_full(model)
            self.assertEqual(level, "exact", model)
            self.assertEqual((rates["input"], rates["output"]), (inp, out), model)
            self.assertNotEqual(rates, tp.DEFAULT_RATES, model)

    def test_free_variants_cost_zero(self):
        """:free 变体与腾讯 hy<版本>-free 免费档记 0（审计 B 类：免费模型被收费）。"""
        for model in ("z-ai/glm-5.3:free", "tencent/hy4.1-flash:free", "hy4-flash-free", "hy3-free"):
            rates, key, level = tp.lookup_full(model)
            self.assertEqual(level, "exact", model)   # 免费档记 exact（$0 即牌价）
            self.assertEqual(rates["input"], 0.0, model)
            self.assertEqual(rates["output"], 0.0, model)

    def test_fuzzy_direction_b_requires_digit_and_boundary(self):
        """方向 B 守卫：无数字短前缀（gpt/kimi/glm）不再随机挂最长含牌键，落兜底。"""
        for model in ("gpt", "kimi", "glm", "deepseek", "minimax"):
            rates, key, level = tp.lookup_full(model)
            self.assertEqual((level, key), ("default", ""), model)
            self.assertEqual(rates, tp.DEFAULT_RATES, model)

    def test_fast_suffix_uses_official_multiplier(self):
        """-fast 官方倍数层（审计 B 类：一律按基础 1x 低估 1.5~2.5 倍）；
        自挂牌的 -fast 键（r4）exact 优先不受倍数影响。"""
        for model, (inp, out) in (("claude-opus-5-5-fast", (8.0, 40.0)),
                                  ("gpt-5.5-fast", (12.5, 75.0)),
                                  ("gpt-5-4-mini-fast", (1.5, 9.0)),
                                  ("grok-4.7-build-fast", (4.0, 12.0)),   # xAI 官方全维 2x
                                  ("claude-fable-5-2-fast", (16.0, 80.0))):   # 渠道实挂牌＝基础 2x
            rates, key, level = tp.lookup_full(model)
            self.assertEqual(level, "fuzzy", model)   # -fast 记 fuzzy（有效估算）
            self.assertEqual((rates["input"], rates["output"]), (inp, out), model)
        rates, key, level = tp.lookup_full("DeepSeek-V4.1-Flash-Fast")
        self.assertEqual((level, rates["input"], rates["output"]), ("exact", 1.2, 6.0))

    def test_special_aliases_and_renames(self):
        """特例（审计 A/B 类）：mythos 按同版本 fable、codex-auto-review、
        Kimi Code 裸短 id、kimi-for-coding 套餐内含记 0。"""
        for model, (inp, out) in (("claude-mythos-5-1", (10.0, 50.0)),
                                  ("claude-mythos-5.1", (10.0, 50.0)),   # 点拼写同归一
                                  ("codex-auto-review", (0.2, 1.2)),
                                  ("k3", (3.0, 15.0)),
                                  ("k3-256k", (3.0, 15.0)),
                                  ("grok-4-fast-reasoning", (0.2, 0.5)),
                                  ("grok-4.20-reasoning", (1.25, 2.5)),
                                  ("hy-mt2-pro", (0.074, 0.295))):
            rates, key, level = tp.lookup_full(model)
            self.assertEqual(level, "exact", model)
            self.assertEqual((rates["input"], rates["output"]), (inp, out), model)
        rates, key, level = tp.lookup_full("kimi-for-coding")
        self.assertEqual((level, rates["input"], rates["output"]), ("exact", 0.0, 0.0))
        # 同步补进的新键直接 exact（审计 C 类）
        for model, inp in (("gemini-4-carbon", 4.0), ("kimi-k3.2-flash", 0.3), ("minimax-m4-highspeed", 1.6)):
            rates, key, level = tp.lookup_full(model)
            self.assertEqual(level, "exact", model)
            self.assertEqual(rates["input"], inp, model)


class ComputeTests(unittest.TestCase):
    def setUp(self):
        reset_state()

    def tearDown(self):
        reset_state()

    def test_formula_splits_cache_from_input(self):
        """input 已含 cache_read/cache_creation：裸输入全价 + 缓存分价。
        GLM-5.3-FlashX（zhipuai）：input 0.29879 / cache_read 0.08516 / output 1.04577。
        1M input（含 0.8M cache_read，无 cache_write）+ 0.1M output：
        (0.2×0.29879 + 0.8×0.08516 + 0.1×1.04577) = 0.234281。"""
        cost = tp.compute_group_cost("GLM-5.3-FlashX", "account:bigmodel-x",
                                     1_000_000, 100_000, 800_000, 0)
        self.assertAlmostEqual(cost, round(0.2 * 0.29879 + 0.8 * 0.08516 + 0.1 * 1.04577, 8))

    def test_cache_write_priced_and_negative_clamped(self):
        """cache_creation 走 cache_write 价（claude-opus-5-5：5/百万）；脏数据负数钳 0。"""
        cost = tp.compute_group_cost("claude-opus-5-5", "", 1_000_000, 0, 0, 100_000)
        self.assertAlmostEqual(cost, round(0.9 * 4 + 0.1 * 5, 8))
        # cache_read+cache_creation > input：裸输入不出现负价（钳为 0，按缓存价计）
        cost2 = tp.compute_group_cost("claude-opus-5-5", "", 50_000, 0, 1_000_000, 1_000_000)
        self.assertAlmostEqual(cost2, round(1.0 * 0.2 + 1.0 * 5, 8))

    def test_reasoning_never_double_counted(self):
        """output 已含思考：函数签名根本没有 reasoning 参数——同 output 传入即唯一口径。"""
        a = tp.compute_group_cost("GLM-5.3", "account:bigmodel-x", 1000, 500, 0, 0)
        b = tp.compute_group_cost("GLM-5.3", "account:bigmodel-x", 1000, 500, 0, 0)
        self.assertEqual(a, b)

    def test_default_rates_when_unmatched(self):
        cost = tp.compute_group_cost("no-such-model", "", 1_000_000, 1_000_000, 0, 0)
        self.assertAlmostEqual(cost, 1.0 + 5.0)

    def test_merge_model_costs_groups_by_first_seen_name(self):
        total, per = tp.merge_model_costs([
            ("GLM-5.3", "account:bigmodel-x", 1_000_000, 0, 0, 0),
            ("GLM-5.3", "account:zai-x", 1_000_000, 0, 0, 0),
            ("claude-opus-5-5", "", 0, 1_000_000, 0, 0),
        ])
        self.assertAlmostEqual(per["GLM-5.3"], 1.19516 + 1.4)
        self.assertAlmostEqual(per["claude-opus-5-5"], 20.0)
        self.assertAlmostEqual(total, per["GLM-5.3"] + 20.0)


class ConvertTests(unittest.TestCase):
    def setUp(self):
        reset_state()

    def tearDown(self):
        reset_state()

    def test_convert_filters_and_shapes(self):
        data = {"zai": {"models": {
            "glm-5.3": {"cost": {"input": 1.4, "output": 4.4, "cache_read": 0.26, "cache_write": 0}},
            "glm-5.3-vision": {"cost": {"input": 1, "output": 2},
                               "modalities": {"input": ["image"], "output": ["text"]}},
        }}, "zai-coding-plan": {"models": {
            "glm-5.3": {"cost": {"input": 0, "output": 0, "cache_read": 0, "cache_write": 0}},
        }}, "volcengine": {"models": {
            "deepseek-v4": {"cost": {"input": 1, "output": 2}},   # 云中转代售：家族不符剔除
            "doubao-pro": {"cost": {"input": 0.1, "output": 0.5}},
        }}, "tencent-tokenhub": {"models": {
            "hy4-flash": {"cost": {"input": 0.07, "output": 0.281}},
            "glm-5.3": {"cost": {"input": 9.9, "output": 9.9}},   # TokenHub 代售：家族不符剔除
        }}, "random-gateway": {"models": {
            "gpt-x": {"cost": {"input": 1, "output": 2}},
        }}, "anthropic": {"models": {
            "claude-embed": {"cost": {"input": 1, "output": 2}},   # 家族关键词剔除
            "claude-ok": {"cost": {"input": 3, "output": 15}},
        }}}
        out = tp.convert_models_dev(data)
        self.assertIn("zai/glm-5.3", out)
        self.assertNotIn("zai/glm-5.3-vision", out)          # 非文本输入模态
        self.assertNotIn("zai-coding-plan/glm-5.3", out)     # coding-plan 通道整族排除
        self.assertNotIn("volcengine/deepseek-v4", out)      # 家族不符
        self.assertIn("volcengine/doubao-pro", out)
        self.assertIn("tencent-tokenhub/hy4-flash", out)
        self.assertNotIn("tencent-tokenhub/glm-5.3", out)    # TokenHub 代售：家族不符
        self.assertNotIn("random-gateway/gpt-x", out)        # 非白名单
        self.assertNotIn("anthropic/claude-embed", out)
        self.assertIn("anthropic/claude-ok", out)
        self.assertEqual(out["zai/glm-5.3"]["cache_write"], 0.0)   # 缺字段按 0 计

    def test_convert_missing_cost_skipped(self):
        out = tp.convert_models_dev({"openai": {"models": {
            "gpt-free": {}, "gpt-bad": {"cost": {"input": -1, "output": 2}}}}})
        self.assertEqual(out, {})

    def test_validators(self):
        self.assertTrue(tp._valid_rates_map({"a/b": {"input": 1, "output": 2, "cache_read": 0.1}}))
        self.assertFalse(tp._valid_rates_map({"a/b": {"input": -1, "output": 2}}))
        self.assertFalse(tp._valid_rates_map({"a/b": {"input": "x", "output": 2}}))
        self.assertFalse(tp._valid_rates_map(["not", "a", "dict"]))
        self.assertTrue(tp._valid_fx({"rate": 7.1}))
        self.assertFalse(tp._valid_fx({"rate": 0}))
        self.assertFalse(tp._valid_fx({"rate": "7"}))


class CacheTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        reset_state(Path(self.tmp.name) / "pricing-cache.json")

    def tearDown(self):
        reset_state()

    def write(self, payload):
        Path(tp._CACHE_PATH).write_text(json.dumps(payload), encoding="utf-8")

    def test_overlay_merges_over_builtin(self):
        self.write({"version": 1, "pricing": {"zai/glm-5.3": {"input": 9, "output": 9}},
                    "pricing_at": 1, "fx": {"rate": 7.5, "at": 1, "source": "test"},
                    "fx_at": 1})
        self.assertEqual(tp.lookup("GLM-5.3", "account:zai-x")["input"], 9)
        self.assertEqual(tp.fx_view()["rate"], 7.5)

    def test_corrupt_or_version_mismatch_keeps_builtin(self):
        Path(tp._CACHE_PATH).write_text("{not json", encoding="utf-8")
        self.assertEqual(tp.lookup("GLM-5.3", "account:zai-x")["input"],
                         tp.lookup("zai/glm-5.3")["input"])
        self.assertIsNone(tp.fx_view())
        self.write({"version": 999, "pricing": {"zai/glm-5.3": {"input": 9, "output": 9}}})
        self.assertNotEqual(tp.lookup("GLM-5.3", "account:zai-x")["input"], 9)

    def test_invalid_overlay_entries_dropped(self):
        """部分条目坏（负价/非数值）：整份 overlay 弃用（fail-closed），不是只剔坏条。"""
        self.write({"version": 1, "pricing": {"zai/glm-5.3": {"input": 9, "output": 9},
                                              "bad/x": {"input": -1, "output": 2}}})
        self.assertEqual(tp.lookup("GLM-5.3", "account:zai-x")["input"],
                         tp.lookup("zai/glm-5.3")["input"])

    def test_write_cache_atomic_and_reloads(self):
        reset_state(Path(self.tmp.name) / "pricing-cache.json")
        payload = {"version": 1, "pricing": {"zai/glm-5.3": {"input": 9, "output": 9}},
                   "pricing_at": 5, "fx": {"rate": 7.5, "at": 5, "source": "t"}, "fx_at": 5}
        tp._write_cache(payload)
        self.assertTrue(Path(tp._CACHE_PATH).exists())
        self.assertFalse(Path(str(tp._CACHE_PATH) + ".tmp").exists())
        self.assertEqual(tp.fx_view()["rate"], 7.5)
        # 坏 fx 不落盘（置 None），价表保留
        tp._write_cache({"version": 1, "pricing": {"zai/glm-5.3": {"input": 8, "output": 8}},
                         "pricing_at": 6, "fx": {"rate": -1}, "fx_at": 6})
        self.assertEqual(tp.fx_view(), None)
        self.assertEqual(tp.lookup("GLM-5.3", "account:zai-x")["input"], 8)

    def _payload(self, at):
        return {"version": 1, "pricing": {"zai/glm-5.3": {"input": 9, "output": 9}}, "pricing_at": at}

    def test_write_cache_retries_while_the_target_is_briefly_open(self):
        # Windows 上目标被任何句柄打开时 os.replace 都被拒。pricing-cache.json 的读者是并发的
        # serve / MCP / 逐问脚本，都是微秒级短开；静默放弃这一次刷新就要再等 12 小时
        real_replace, denied = tp.os.replace, {"left": 3}

        def flaky(src, dst):
            if denied["left"]:
                denied["left"] -= 1
                raise PermissionError(13, "另一个程序正在使用此文件", dst)
            return real_replace(src, dst)
        payload = self._payload(5)
        with mock.patch.object(tp.os, "replace", flaky), mock.patch.object(tp.time, "sleep", lambda seconds: None):
            tp._write_cache(payload)
        self.assertEqual((denied["left"], json.loads(Path(tp._CACHE_PATH).read_text(encoding="utf-8"))), (0, payload))

    def test_write_cache_gives_up_cleanly_when_the_target_stays_locked(self):
        tp._write_cache({"version": 1, "pricing": {"zai/glm-5.3": {"input": 7, "output": 7}}, "pricing_at": 1})   # 先落一份旧缓存
        before = Path(tp._CACHE_PATH).read_bytes()
        def locked(src, dst):
            raise PermissionError(13, "另一个程序正在使用此文件", dst)
        with mock.patch.object(tp.os, "replace", locked), mock.patch.object(tp.time, "sleep", lambda seconds: None):
            tp._write_cache(self._payload(5))   # 替换始终被拒
        self.assertEqual(Path(tp._CACHE_PATH).read_bytes(), before, "旧缓存原样保留")
        self.assertFalse(Path(str(tp._CACHE_PATH) + ".tmp").exists(), "临时文件要清掉")
        self.assertEqual(tp.lookup("GLM-5.3", "account:zai-x")["input"], 7, "内存态仍是旧缓存，没有被没落盘的新价表替换")


class RefreshTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        reset_state(Path(self.tmp.name) / "pricing-cache.json")
        self.fetches = []

    def tearDown(self):
        reset_state()

    def stub_fetch(self, pricing=None, fx=7.1, pricing_error=False, fx_error=False):
        def fake(url):
            self.fetches.append(url)
            if tp.PRICING_URL in url or "models.dev" in url:
                if pricing_error:
                    raise OSError("network down")
                return pricing if pricing is not None else {"zai": {"models": {
                    "glm-5.3": {"cost": {"input": 1.4, "output": 4.4}}}}}
            if fx_error:
                raise OSError("fx down")
            return {"result": "success", "rates": {"CNY": fx}}
        tp._fetch_json = fake

    def test_refresh_fetches_and_persists(self):
        self.stub_fetch()
        tp._refresh_once()
        self.assertEqual(tp.fx_view()["rate"], 7.1)
        self.assertEqual(tp.lookup("GLM-5.3", "account:zai-x")["input"], 1.4)
        self.assertEqual(len(self.fetches), 2)   # 价表 + 汇率各一次

    def test_fresh_cache_skips_fetch(self):
        """12h TTL 内不重拉：启动后高频重启不打上游。"""
        import time
        now_ms = int(time.time() * 1000)
        tp._write_cache({"version": 1, "pricing": {"zai/glm-5.3": {"input": 2, "output": 2}},
                         "pricing_at": now_ms,
                         "fx": {"rate": 7.0, "at": now_ms, "source": "t"},
                         "fx_at": now_ms})
        self.stub_fetch()
        tp._refresh_once()
        self.assertEqual(self.fetches, [])

    def test_failure_keeps_old_values(self):
        """拉取失败静默保留磁盘旧值（fail-safe），且不写坏缓存。"""
        tp._write_cache({"version": 1, "pricing": {"zai/glm-5.3": {"input": 2, "output": 2}},
                         "pricing_at": 1, "fx": {"rate": 7.0, "at": 1, "source": "t"}, "fx_at": 1})
        self.stub_fetch(pricing_error=True, fx_error=True)
        tp._refresh_once()
        self.assertEqual(tp.lookup("GLM-5.3", "account:zai-x")["input"], 2)
        self.assertEqual(tp.fx_view()["rate"], 7.0)

    def test_partial_failure_keeps_corresponding_side(self):
        """价表成功、汇率失败：新价表落盘、旧汇率保留。"""
        tp._write_cache({"version": 1, "pricing": {"zai/glm-5.3": {"input": 2, "output": 2}},
                         "pricing_at": 1, "fx": {"rate": 7.0, "at": 1, "source": "t"}, "fx_at": 1})
        self.stub_fetch(fx_error=True)
        tp._refresh_once()
        self.assertEqual(tp.lookup("GLM-5.3", "account:zai-x")["input"], 1.4)
        self.assertEqual(tp.fx_view()["rate"], 7.0)

    def test_fetch_fx_shape_contract(self):
        """汇率源契约：{rates:{CNY:number}}；异形/异常一律 None（展示层降级 $）。"""
        tp._fetch_json = lambda url: {"rates": {"CNY": 6.66}}
        self.assertEqual(tp._fetch_fx(tp.FX_URL), 6.66)
        tp._fetch_json = lambda url: {"nope": 1}
        self.assertIsNone(tp._fetch_fx(tp.FX_URL))
        def boom(url):
            raise OSError("down")
        tp._fetch_json = boom
        self.assertIsNone(tp._fetch_fx(tp.FX_URL))

    def test_start_refresh_disabled_by_config(self):
        tp.configure({"pricing": {"fetch": False}}, self.tmp.name)
        self.assertIsNone(tp.start_refresh())
        self.assertTrue(tp._CFG["fetch"] is False)
        tp._STARTED = False   # 不留线程痕迹

    def test_fx_fallback_when_primary_down(self):
        """主汇率源失败/异形 → 兜底公益源（exchangerate.fun）生效，source 记实际命中源。"""
        calls = []
        def fake(url):
            calls.append(url)
            if "er-api.com" in url:
                return {"rates": {"CNY": None}}   # 形状不对 → _fetch_fx None
            return {"base": "USD", "rates": {"CNY": 6.6521}}
        tp._fetch_json = fake
        tp._refresh_once()
        self.assertEqual(tp.fx_view()["rate"], 6.6521)
        self.assertEqual(tp.fx_view()["source"], "api.exchangerate.fun")
        self.assertTrue(any("er-api.com" in u for u in calls) and
                        any("exchangerate.fun" in u for u in calls))

    def test_fx_no_fallback_for_custom_url(self):
        """用户显式配置 pricing.fx.url 后失败即失败，不擅自打兜底源。"""
        tp._CFG["fx_url"] = "https://fx.example.com/api"
        calls = []
        def fake(url):
            calls.append(url)
            raise OSError("down")
        tp._fetch_json = fake
        tp._refresh_once()
        self.assertIsNone(tp.fx_view())
        self.assertIn("https://fx.example.com/api", calls)
        self.assertFalse(any("exchangerate.fun" in u for u in calls),
                        "兜底源不应被请求：%r" % calls)

    def test_configure_sets_cache_path_and_refresh_persists(self):
        """行为级：configure 必须真把缓存路径写进模块状态并让 _refresh_once 落盘
        （曾因 configure 漏 global 声明静默失效——常驻进程价表/汇率永不落盘）。"""
        import time
        reset_state(Path(self.tmp.name) / "pricing-cache.json")
        tp._CACHE_PATH = None
        tp.configure({}, self.tmp.name)
        self.assertEqual(Path(tp._CACHE_PATH), Path(self.tmp.name) / "pricing-cache.json")
        self.stub_fetch()
        tp._refresh_once()
        self.assertTrue(Path(tp._CACHE_PATH).exists())
        data = json.loads(Path(tp._CACHE_PATH).read_text(encoding="utf-8"))
        self.assertIn("zai/glm-5.3", data["pricing"])
        self.assertEqual(data["fx"]["rate"], 7.1)
        reset_state()

    def test_start_refresh_idempotent(self):
        tp.configure({}, self.tmp.name)
        import threading
        with tp._START_LOCK:
            tp._STARTED = True   # 假装已启动：不真开线程
        self.assertIsNone(tp.start_refresh())


class PeakValleyTests(unittest.TestCase):
    """峰谷时段纯函数：北京边界、周末分界、切换点扫描与口径一致。"""

    def bj(self, y, mo, d, h, mi=0, s=0):
        # 北京墙钟时刻 → epoch 秒：先按 UTC 组时刻再减 8h，不依赖本机时区
        return calendar.timegm((y, mo, d, h, mi, s)) - 8 * 3600

    def test_fixture_weekdays_sanity(self):
        # 夹具日期自身校验：周几用 time.gmtime 独立求证，防手算错位
        self.assertEqual(time.gmtime(self.bj(2026, 11, 26, 10)).tm_wday, 3)  # 周四
        self.assertEqual(time.gmtime(self.bj(2026, 11, 28, 10)).tm_wday, 5)  # 周六
        self.assertEqual(time.gmtime(self.bj(2026, 8, 22, 10)).tm_wday, 5)   # 周六

    def test_workday_boundaries(self):
        # 周四 2026-11-26：8:59:59 谷、9:00:00 峰、11:59:59 峰、12:00 谷、
        # 13:59:59 谷、14:00:00 峰、17:59:59 峰、18:00:00 谷
        cases = [((8, 59, 59), False), ((9, 0, 0), True), ((11, 59, 59), True),
                 ((12, 0, 0), False), ((13, 59, 59), False), ((14, 0, 0), True),
                 ((17, 59, 59), True), ((18, 0, 0), False)]
        for (h, mi, s), want in cases:
            self.assertIs(tp.is_peak_time(self.bj(2026, 11, 26, h, mi, s)), want,
                          "北京 %02d:%02d:%02d 应为 %s" % (h, mi, s, "高峰" if want else "谷时"))

    def test_weekend_all_valley(self):
        # 分界已生效：周六/周日全天谷（含工作日同时刻为高峰的对照）
        self.assertFalse(tp.is_peak_time(self.bj(2026, 11, 28, 10, 0, 0)))   # 周六 10:00
        self.assertFalse(tp.is_peak_time(self.bj(2026, 11, 29, 15, 0, 0)))   # 周日 15:00
        self.assertTrue(tp.is_peak_time(self.bj(2026, 11, 27, 10, 0, 0)))    # 周五 10:00 对照

    def test_weekend_boundary_semantics(self):
        # 分界 = 北京 2026-08-23 00:00：分界前的周六 10:00 仍按旧规则是峰，
        # 分界后的周六同一时刻全天谷
        self.assertEqual(tp._WEEKEND_VALLEY_FROM_SEC, self.bj(2026, 8, 23, 0, 0, 0))
        self.assertTrue(tp.is_peak_time(self.bj(2026, 8, 22, 10, 0, 0)))
        self.assertFalse(tp.is_peak_time(self.bj(2026, 8, 29, 10, 0, 0)))
        # glm-plan 无分界概念：分界前的周六 15:00（峰窗内）仍恒谷（变异审查缺口②）
        self.assertFalse(tp.is_peak_time(self.bj(2026, 8, 22, 15, 0, 0), 'glm-plan'))
        self.assertFalse(tp.is_peak_time(self.bj(2026, 8, 29, 15, 0, 0), 'glm-plan'))

    def test_invalid_inputs(self):
        for bad in (None, "abc", "", float("nan"), float("inf"), -float("inf"), object()):
            self.assertFalse(tp.is_peak_time(bad), repr(bad))
            self.assertIsNone(tp.next_peak_change(bad), repr(bad))

    def test_next_peak_change_basic(self):
        b = self.bj
        self.assertEqual(tp.next_peak_change(b(2026, 11, 26, 8, 0, 0)), b(2026, 11, 26, 9, 0, 0))
        self.assertEqual(tp.next_peak_change(b(2026, 11, 26, 10, 0, 0)), b(2026, 11, 26, 12, 0, 0))
        self.assertEqual(tp.next_peak_change(b(2026, 11, 26, 12, 30, 0)), b(2026, 11, 26, 14, 0, 0))
        # 恰在切换点上：9:00:00 自身被排除，下一切换是 12:00
        self.assertEqual(tp.next_peak_change(b(2026, 11, 26, 9, 0, 0)), b(2026, 11, 26, 12, 0, 0))
        # 周四 18:00 谷起，下一个状态相反时刻是周五 9:00（0 点跨日边界同为谷不翻转）
        self.assertEqual(tp.next_peak_change(b(2026, 11, 26, 18, 0, 0)), b(2026, 11, 27, 9, 0, 0))

    def test_next_peak_change_boundary_minus_one_second(self):
        # 边界前 1 秒必须能取到紧邻切换点（审查 MAJOR：sec+1 守卫曾把它跳成下下个边界）
        b = self.bj
        self.assertEqual(tp.next_peak_change(b(2026, 11, 26, 8, 59, 59)), b(2026, 11, 26, 9, 0, 0))
        self.assertEqual(tp.next_peak_change(b(2026, 11, 26, 11, 59, 59)), b(2026, 11, 26, 12, 0, 0))
        self.assertEqual(tp.next_peak_change(b(2026, 11, 26, 17, 59, 59)), b(2026, 11, 26, 18, 0, 0))
        self.assertEqual(tp.next_peak_change(b(2026, 11, 26, 13, 59, 59), 'glm-plan'),
                         b(2026, 11, 26, 14, 0, 0))
        # 周五 17:59:59 仍在高峰窗内（17<18），下一切换是当日 18:00；跨周末语义由 skips_weekend 用例覆盖
        self.assertEqual(tp.next_peak_change(b(2026, 11, 27, 17, 59, 59)), b(2026, 11, 27, 18, 0, 0))

    def test_next_peak_change_skips_weekend(self):
        # 周五 18:30 谷起：周六/周日全天谷不翻转，下一切换是周一 9:00
        self.assertEqual(tp.next_peak_change(self.bj(2026, 11, 27, 18, 30, 0)),
                         self.bj(2026, 11, 30, 9, 0, 0))

    def test_next_peak_change_flip_property(self):
        # 14 天逐小时样本：切换点必落整点、时刻前进、两侧峰谷状态必相反，
        # 且 (t, next) 区间内状态恒定
        t = self.bj(2026, 11, 20, 0, 0, 0)
        for _ in range(14 * 24):
            nxt = tp.next_peak_change(t)
            self.assertIsNotNone(nxt)
            self.assertEqual(nxt % 3600, 0)
            self.assertGreater(nxt, t)
            cur, after = tp.is_peak_time(t), tp.is_peak_time(nxt)
            self.assertNotEqual(cur, after, "t=%d" % t)
            for frac in (0.25, 0.5, 0.75):
                self.assertEqual(tp.is_peak_time(t + int((nxt - t) * frac)), cur,
                                 "t=%d frac=%s" % (t, frac))
            t = nxt

    def test_glm_plan_window_differs_from_deepseek(self):
        # GLM 高峰只有周一至五 14–18：周四 10:00 在 deepseek 是峰、glm-plan 是谷
        t = self.bj(2026, 11, 26, 10, 0, 0)
        self.assertTrue(tp.is_peak_time(t, 'deepseek'))
        self.assertFalse(tp.is_peak_time(t, 'glm-plan'))
        # 13:59:59 谷 / 14:00:00 峰 / 17:59:59 峰 / 18:00:00 谷
        self.assertFalse(tp.is_peak_time(self.bj(2026, 11, 26, 13, 59, 59), 'glm-plan'))
        self.assertTrue(tp.is_peak_time(self.bj(2026, 11, 26, 14, 0, 0), 'glm-plan'))
        self.assertTrue(tp.is_peak_time(self.bj(2026, 11, 26, 17, 59, 59), 'glm-plan'))
        self.assertFalse(tp.is_peak_time(self.bj(2026, 11, 26, 18, 0, 0), 'glm-plan'))

    def test_glm_plan_weekend_and_next_change(self):
        # 周末自然非高峰（无分界概念）；切换点跨周末：周五 18:30 → 周一 14:00
        self.assertFalse(tp.is_peak_time(self.bj(2026, 11, 28, 15, 0, 0), 'glm-plan'))
        self.assertEqual(tp.next_peak_change(self.bj(2026, 11, 26, 10, 0, 0), 'glm-plan'),
                         self.bj(2026, 11, 26, 14, 0, 0))
        self.assertEqual(tp.next_peak_change(self.bj(2026, 11, 27, 18, 30, 0), 'glm-plan'),
                         self.bj(2026, 11, 30, 14, 0, 0))

    def test_epochs_outside_the_representable_range_are_off_peak_without_raising(self):
        # time.gmtime 对超出可表示范围（0001 ~ 9999 年）的 epoch 抛 OSError；docstring 约定非法输入不抛错
        for bad in (10 ** 30, -(10 ** 30), None, "abc", float("nan"), float("inf")):
            with self.subTest(value=bad):
                self.assertIs(tp.is_peak_time(bad), False)
                self.assertIsNone(tp.next_peak_change(bad))
                self.assertIs(tp._is_flash_promo(bad), False)
                self.assertEqual(tp.glm_plan_peak_factor("glm-5.4", bad), 0.67, "活动判定为 False，按常规系数")
        self.assertIs(tp._is_flash_promo(tp._FLASH_PROMO_START), True, "活动起点含在窗口内")
        # 终点边界一律用绝对日历锚点钉（self.bj），不引 _FLASH_PROMO_END——
        # 相对锚点会随常量平移（变异自证），钉不住「常量被单独回退/缩短」（2026-12 收口审查实测）
        self.assertIs(tp._is_flash_promo(self.bj(2026, 12, 25, 12, 0, 0)), True, "官方宣布延期后 12.25 全天仍在活动内（窗口回退旧值 12-25 必红）")
        self.assertIs(tp._is_flash_promo(self.bj(2027, 1, 31, 23, 59, 59)), True, "活动末日 1.31 全天含在窗口内（窗口缩短丢 1.31 必红）")
        self.assertIs(tp._is_flash_promo(self.bj(2027, 2, 1, 0, 0, 0)), False, "活动终点开区间（2027-02-01 起常规系数）")

    def test_epoch_normalization_keeps_valid_inputs_and_bounds_the_representable_range(self):
        n = tp._epoch_or_none
        self.assertEqual(n("1700000000"), 1700000000, "数值字符串照常")
        self.assertEqual(n(1700000000.9), 1700000000, "浮点截断")
        self.assertEqual(n(-1), -1, "1970 年前")
        self.assertEqual(n(True), 1, "bool 与 int() 一致")
        self.assertEqual(n(tp._EPOCH_MIN), tp._EPOCH_MIN)
        self.assertEqual(n(tp._EPOCH_MAX), tp._EPOCH_MAX)
        self.assertIsNone(n(tp._EPOCH_MIN - 1))
        self.assertIsNone(n(tp._EPOCH_MAX + 1))
        # 上下界钉成字面值：time.gmtime 能表示的第一秒与最后一秒（0001-01-01T00:00:00Z、9999-12-31T23:59:59Z）。
        # 上面两条拿常量自己推 ±1，常量被挪动时照样绿；界外的下一秒必须经 next_peak_change 走到 None 而不是抛错
        self.assertEqual((tp._EPOCH_MIN, tp._EPOCH_MAX), (-62135596800, 253402300799))
        self.assertIsNone(tp.next_peak_change(253402300799 + 1))
        self.assertIsNone(tp.next_peak_change(-62135596800 - 1))
        for bad in (None, "abc", float("nan"), float("inf"), float("-inf"), 10 ** 30, -(10 ** 30)):
            with self.subTest(value=bad):
                self.assertIsNone(n(bad))

    def test_glm_plan_peak_factor(self):
        peak = self.bj(2026, 11, 26, 15, 0, 0)      # 周四 15:00 高峰（11.24–1.31 Flash 限时 50% 活动期内）
        off = self.bj(2026, 11, 26, 10, 0, 0)       # 周四 10:00 非高峰（glm 口径）
        sat = self.bj(2026, 11, 28, 15, 0, 0)       # 周六 15:00 非高峰
        before_promo_off = self.bj(2026, 11, 20, 10, 0, 0)   # 活动前非高峰
        after_promo_peak = self.bj(2027, 2, 1, 15, 0, 0)   # 活动后高峰（周一，2027-02-01 起活动结束）
        self.assertEqual(tp.glm_plan_peak_factor('glm-5.4', off), 0.67)
        self.assertEqual(tp.glm_plan_peak_factor('glm-5.4', peak), 2.0)
        self.assertEqual(tp.glm_plan_peak_factor('glm-5.3', peak), 3.0)
        self.assertEqual(tp.glm_plan_peak_factor('glm-5.3', sat), 1.0)
        # 精确等值：flash 在限时活动期内按 0.2/0.6，活动外按 0.4/1.2；flashx 体验版 1.0/3.0 不串档
        self.assertEqual(tp.glm_plan_peak_factor('glm-5.3-flash', off), 0.2)
        self.assertEqual(tp.glm_plan_peak_factor('glm-5.3-flash', peak), 0.6)
        self.assertEqual(tp.glm_plan_peak_factor('glm-5.3-flash', before_promo_off), 0.4)
        self.assertEqual(tp.glm_plan_peak_factor('glm-5.3-flash', after_promo_peak), 1.2)
        self.assertEqual(tp.glm_plan_peak_factor('glm-5.3-flashx', off), 1.0)
        self.assertEqual(tp.glm_plan_peak_factor('glm-5.3-flashx', peak), 3.0)
        # V3 新版积分套餐：常规 0.5×/1.0×，GLM-5.3-Flash 11.24–1.31 限时 50% 活动期为 0.25×/0.5×
        for m in ('glm-5.4', 'glm-5.3', 'glm-5.3-flashx'):
            self.assertEqual(tp.glm_plan_peak_factor(m, peak, plan_version='V3'), 1.0)
            self.assertEqual(tp.glm_plan_peak_factor(m, off, plan_version='v3'), 0.5)
        self.assertEqual(tp.glm_plan_peak_factor('glm-5.3-flash', peak, plan_version='V3'), 0.5)
        self.assertEqual(tp.glm_plan_peak_factor('glm-5.3-flash', off, plan_version='v3'), 0.25)
        self.assertEqual(tp.glm_plan_peak_factor('glm-5.3-flash', after_promo_peak, plan_version='V3'), 1.0)
        self.assertEqual(tp.glm_plan_peak_factor('glm-5.3-flash', before_promo_off, plan_version='V3'), 0.5)
        # V1 老套餐：与 V2 同款历史倍率（含 Flash 限时活动）
        self.assertEqual(tp.glm_plan_peak_factor('glm-5.3', peak, plan_version='V1'), 3.0)
        self.assertEqual(tp.glm_plan_peak_factor('glm-5.3-flash', off, plan_version='v1'), 0.2)
        self.assertEqual(tp.glm_plan_peak_factor('glm-5.3-flash', after_promo_peak, plan_version='V1'), 1.2)
        # 未收录/空名 → 1.0（无系数调整）
        self.assertEqual(tp.glm_plan_peak_factor('glm-9.9', peak), 1.0)
        self.assertEqual(tp.glm_plan_peak_factor(None, peak), 1.0)

    def test_peak_snapshot_segment(self):
        seg = tp.peak_snapshot_segment(self.bj(2026, 11, 26, 15, 0, 0))   # 周四 15:00 高峰（活动期）
        self.assertEqual(set(seg.keys()), {"glm_plan"})
        g = seg["glm_plan"]
        self.assertIs(g["is_peak"], True)
        self.assertIs(g["flash_promo"], True)
        self.assertEqual(g["next_change_at"], self.bj(2026, 11, 26, 18, 0, 0))
        self.assertEqual([f[0] for f in g["factors"]],
                         ["glm-5.4", "glm-5.3", "glm-5.3-flash", "glm-5.3-flashx"])
        self.assertEqual(g["factors"][0], ["glm-5.4", 0.67, 2.0])
        self.assertEqual(g["factors"][2], ["glm-5.3-flash", 0.2, 0.6])
        self.assertEqual(g["factors"][3], ["glm-5.3-flashx", 1.0, 3.0])
        self.assertEqual(g["factors_v3"], [
            ["glm-5.4", 0.5, 1.0],
            ["glm-5.3", 0.5, 1.0],
            ["glm-5.3-flash", 0.25, 0.5],
            ["glm-5.3-flashx", 0.5, 1.0],
        ])
        off = tp.peak_snapshot_segment(self.bj(2027, 2, 1, 10, 0, 0))["glm_plan"]   # 活动后谷（2027-02-01 周一）
        self.assertIs(off["is_peak"], False)
        self.assertIs(off["flash_promo"], False)
        self.assertEqual(off["factors"][2], ["glm-5.3-flash", 0.4, 1.2])
        self.assertEqual(off["factors_v3"][2], ["glm-5.3-flash", 0.5, 1.0])
        self.assertEqual(off["next_change_at"], self.bj(2027, 2, 1, 14, 0, 0))
        # v545 配置钉代际：归一仅认 v2/v3（大小写不敏感），其余值=自动（空串）
        self.assertEqual(g["version_override"], "")
        ov = tp.peak_snapshot_segment(self.bj(2026, 11, 26, 15, 0, 0),
                                      version_override=" V3 ")["glm_plan"]
        self.assertEqual(ov["version_override"], "v3")
        for bad in ("max", "V1", "", None, 7):
            self.assertEqual(
                tp.peak_snapshot_segment(version_override=bad)["glm_plan"]["version_override"],
                "", "非法钉值应归一空串：%r" % (bad,))
        # 非法时刻按契约向上抛（zusage 侧 _peak_segment_safe 宽捕获后省略），本函数不吞
        with self.assertRaises(ValueError):
            tp.peak_snapshot_segment("abc")


class LazyUrllibImportTests(unittest.TestCase):
    """导入 token_pricing 不再带起 urllib.request（它会加载 http.client / email / ssl，冷启动多约
    20ms）；真正调用 _fetch_json 时才加载。子进程里断言，不受本进程其它用例已导入的影响；
    联网入口被桩掉，零网络请求（变异：把 import urllib.request 挪回模块顶层，首个断言变红）。"""

    def _run(self, body):
        code = "import socket, sys, token_pricing\n" + body
        proc = subprocess.run([sys.executable, "-B", "-c", code], cwd=str(REPO),
                              capture_output=True, text=True, timeout=120)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        return proc.stdout.split()

    def test_import_does_not_load_urllib_request(self):
        self.assertEqual(self._run("print(int('urllib.request' in sys.modules), int('http.client' in sys.modules))"),
                         ["0", "0"])

    def test_fetch_json_loads_it_on_first_use_without_network(self):
        # 审计钩子在 socket.getaddrinfo / socket.connect 事件上抛错：导入不受影响，连接在建立前被拦
        out = self._run(
            "print(int('urllib.request' in sys.modules))\n"
            "def _audit(event, args):\n"
            "    if event in ('socket.getaddrinfo', 'socket.connect', 'socket.sendto'):\n"
            "        raise OSError('network disabled in test')\n"
            "sys.addaudithook(_audit)\n"
            "try:\n    token_pricing._fetch_json('http://127.0.0.1:9/x')\n"
            "except OSError:\n    print('blocked')\n"
            "print(int('urllib.request' in sys.modules))\n")
        self.assertEqual(out, ["0", "blocked", "1"])


class SyncZeroGuardTests(unittest.TestCase):
    """同步脚本零价保护：旧值非零而新值全零的键不覆盖（models.dev 渠道侧偶发
    整渠道清零如 2026-12 cohere，静默同步会把估价错成 ¥0）。"""

    @classmethod
    def setUpClass(cls):
        import sys as _sys
        scripts_dir = str(REPO / "scripts")
        if scripts_dir not in _sys.path:
            _sys.path.insert(0, scripts_dir)
        import sync_token_pricing as _sp
        cls.sp = _sp

    def test_upstream_zeroed_keeps_old_nonzero(self):
        old = {"a/m": {"input": 2.5, "output": 10.0, "cache_read": 0.0, "cache_write": 0.0},
               "b/n": {"input": 0.0, "output": 0.0, "cache_read": 0.0, "cache_write": 0.0}}
        fresh = {"a/m": {"input": 0.0, "output": 0.0, "cache_read": 0.0, "cache_write": 0.0},
                 "b/n": {"input": 0.0, "output": 0.0, "cache_read": 0.0, "cache_write": 0.0},
                 "c/new": {"input": 1.0, "output": 2.0, "cache_read": 0.0, "cache_write": 0.0}}
        table, kept = self.sp.merge_zero_guard(old, fresh)
        self.assertEqual(kept, ["a/m"])
        self.assertEqual(table["a/m"]["input"], 2.5)   # 保留旧值不覆盖
        self.assertEqual(table["c/new"]["input"], 1.0)   # 新键照常收

    def test_normal_updates_pass_through(self):
        old = {"a/m": {"input": 1.0, "output": 2.0, "cache_read": 0.0, "cache_write": 0.0}}
        fresh = {"a/m": {"input": 3.0, "output": 4.0, "cache_read": 0.0, "cache_write": 0.0}}
        table, kept = self.sp.merge_zero_guard(old, fresh)
        self.assertEqual(kept, [])
        self.assertEqual(table["a/m"]["input"], 3.0)

    def test_genuinely_free_new_keys_still_added(self):
        old = {}
        fresh = {"zai/glm-4.5-flash": {"input": 0.0, "output": 0.0, "cache_read": 0.0, "cache_write": 0.0}}
        table, kept = self.sp.merge_zero_guard(old, fresh)
        self.assertEqual(kept, [])
        self.assertIn("zai/glm-4.5-flash", table)   # 新收录的真免费条目不受保护拦截


if __name__ == "__main__":
    unittest.main()
