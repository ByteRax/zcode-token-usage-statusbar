# -*- coding: utf-8 -*-
"""模型 token 单价表与预估费用计算（v202）。

数据链：内置 PRICING（scripts/sync_token_pricing.py 从 models.dev 增量同步烘焙）
+ 运行时覆盖层（serve 常驻进程内 12h 定时拉 models.dev 与 USD→CNY 汇率，落盘
运行目录 pricing-cache.json；拉取失败/结构校验不过静默保留旧值）。
费用口径（本库 model_usage 特有，勿照抄外部 dsh 口径）：input_tokens 已含
cache_read 与 cache_creation、output_tokens 已含 reasoning，因此
    裸输入     = max(0, input − cache_read − cache_creation)   # 全价
    cost_usd  = (裸输入×input + cache_read×cache_read + cache_creation×cache_write
                 + output×output) ÷ 1e6
单价 USD/百万 token；表内缺费率字段按 0 计（供应商标"缓存不计费"）；
模型未命中按 DEFAULT_RATES 兜底均价估算（用户选定口径，可能偏差一个数量级）。
一次性 CLI（json 子命令）只读不拉网；config pricing.fetch=false 彻底关闭联网。
币种换算不在本模块：快照只带 cost_usd 原值与 fx 汇率，¥ 在展示层相乘。
"""
import calendar
import json
import math
import os
import re
import threading
import time
from pathlib import Path

PRICING_URL = "https://models.dev/api.json"
FX_URL = "https://open.er-api.com/v6/latest/USD"
# 主汇率源失败时的兜底（FreeExchangeRateApi 公益接口，rates.CNY 同形；仅在用户未
# 自定义 pricing.fx.url 时启用——显式配置的源失败应保持失败，不擅自打第三方）
FX_FALLBACK_URL = "https://api.exchangerate.fun/latest?base=USD"
FETCH_TIMEOUT_S = 10.0
SYNC_INTERVAL_S = 12 * 3600        # 12h 定时同步（用户设定）
PRICING_TTL_MS = SYNC_INTERVAL_S * 1000
CACHE_VERSION = 1
# 兜底均价（juejin-usage 同款）：未匹配模型按此估算而非计 0
DEFAULT_RATES = {"input": 1.0, "output": 5.0, "cache_read": 0.1, "cache_write": 1.25}

# ---- models.dev 官方渠道白名单（与 scripts/sync_token_pricing.py 共用）----
# 只收第一方官方渠道；coding-plan 通道条目多为套餐内含（cost 全 0），整族排除，
# 其高速变体由同步脚本按同厂基础模型派生牌价。
OFFICIAL_PROVIDERS = frozenset((
    "anthropic", "openai", "google", "xai", "deepseek",
    "alibaba", "alibaba-cn", "moonshotai", "moonshotai-cn",
    "minimax", "minimax-cn", "zai", "zhipuai", "xiaomi",
    "stepfun", "mistral", "meta", "volcengine", "cohere",
    "tencent-tokenhub",
))
# 各 provider 只收自家模型家族（剔除云中转代售：volcengine 卖 deepseek、alibaba 卖 glm、
# tencent TokenHub 代售 glm/kimi/deepseek 等）
PROVIDER_FAMILIES = {
    "volcengine": ("doubao", "seed"),
    "alibaba": ("qwen", "qwq", "wan"),
    "alibaba-cn": ("qwen", "qwq", "wan"),
    "tencent-tokenhub": ("hy",),
}
EXCLUDE_ID_RE = re.compile(
    r"embed|rerank|transcri|audio|video|image|imagen|tts|speech|realtime|"
    r"moderation|guard|diffusion|sora|veo|whisper", re.I)


def is_syncable_model(model_id, info):
    """models.dev 模型条目是否收进价表：须有有限非负的 input/output 牌价、
    输入模态含文本（无 modalities 字段视为文本）、id 不含非文本家族关键词。"""
    cost = info.get("cost") if isinstance(info, dict) else None
    if not isinstance(cost, dict):
        return False
    for k in ("input", "output"):
        v = cost.get(k)
        if not isinstance(v, (int, float)) or not math.isfinite(v) or v < 0:
            return False
    mods = info.get("modalities") if isinstance(info, dict) else None
    if isinstance(mods, dict) and mods.get("input") and "text" not in mods["input"]:
        return False
    return not EXCLUDE_ID_RE.search(model_id or "")


def rates_of(cost):
    """models.dev cost 对象 → 四价 dict（USD/百万 token）。缺字段按 0（该维度不计费）。"""
    out = {}
    for k in ("input", "output", "cache_read", "cache_write"):
        v = (cost or {}).get(k)
        out[k] = round(float(v), 6) if isinstance(v, (int, float)) and math.isfinite(v) and v >= 0 else 0.0
    return out


def convert_models_dev(data):
    """models.dev api.json → {「provider/model」(小写): 四价}；只收白名单官方渠道。"""
    out = {}
    if not isinstance(data, dict):
        return out
    for prov, pdata in data.items():
        if prov not in OFFICIAL_PROVIDERS or not isinstance(pdata, dict):
            continue
        fam = PROVIDER_FAMILIES.get(prov)
        for mid, info in (pdata.get("models") or {}).items():
            if not isinstance(info, dict):
                continue
            if fam and not str(mid).lower().startswith(fam):
                continue
            if not is_syncable_model(mid, info):
                continue
            out[prov.lower() + "/" + str(mid).lower()] = rates_of(info.get("cost"))
    return out


# ---------------------------------------------------------------------------
# BEGIN PRICING DATA —— scripts/sync_token_pricing.py 生成段（勿手工改单条；
PRICING = {
 "alibaba-cn/qwen-deep-research": {"cache_read": 0.0, "cache_write": 0.0, "input": 7.742, "output": 23.367},
 "alibaba-cn/qwen-doc-turbo": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.087, "output": 0.144},
 "alibaba-cn/qwen-flash": {"cache_read": 0.0044, "cache_write": 0.0275, "input": 0.022, "output": 0.216},
 "alibaba-cn/qwen-long": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.072, "output": 0.287},
 "alibaba-cn/qwen-math-plus": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.574, "output": 1.721},
 "alibaba-cn/qwen-math-turbo": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.287, "output": 0.861},
 "alibaba-cn/qwen-max": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.345, "output": 1.377},
 "alibaba-cn/qwen-mt-plus": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.259, "output": 0.775},
 "alibaba-cn/qwen-mt-turbo": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.101, "output": 0.28},
 "alibaba-cn/qwen-omni-turbo": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.058, "output": 0.23},
 "alibaba-cn/qwen-plus": {"cache_read": 0.023, "cache_write": 0.144, "input": 0.115, "output": 0.287},
 "alibaba-cn/qwen-plus-character": {"cache_read": 0.023, "cache_write": 0.144, "input": 0.115, "output": 0.287},
 "alibaba-cn/qwen-turbo": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.044, "output": 0.087},
 "alibaba-cn/qwen-vl-max": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.23, "output": 0.574},
 "alibaba-cn/qwen-vl-ocr": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.043, "output": 0.072},
 "alibaba-cn/qwen-vl-plus": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.115, "output": 0.287},
 "alibaba-cn/qwen2-5-omni-7b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.087, "output": 0.345},
 "alibaba-cn/qwen3-14b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.144, "output": 0.574},
 "alibaba-cn/qwen3-235b-a22b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.287, "output": 1.147},
 "alibaba-cn/qwen3-32b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.287, "output": 1.147},
 "alibaba-cn/qwen3-8b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.072, "output": 0.287},
 "alibaba-cn/qwen3-coder-30b-a3b-instruct": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.216, "output": 0.861},
 "alibaba-cn/qwen3-coder-480b-a35b-instruct": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.861, "output": 3.441},
 "alibaba-cn/qwen3-coder-flash": {"cache_read": 0.0288, "cache_write": 0.18, "input": 0.144, "output": 0.574},
 "alibaba-cn/qwen3-coder-plus": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.574, "output": 2.296},
 "alibaba-cn/qwen3-max": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.359, "output": 1.434},
 "alibaba-cn/qwen3-next-80b-a3b-instruct": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.144, "output": 0.574},
 "alibaba-cn/qwen3-next-80b-a3b-thinking": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.144, "output": 1.434},
 "alibaba-cn/qwen3-omni-flash": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.258, "output": 0.989},
 "alibaba-cn/qwen3-vl-235b-a22b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.286705, "output": 1.14682},
 "alibaba-cn/qwen3-vl-30b-a3b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.108, "output": 0.431},
 "alibaba-cn/qwen3-vl-plus": {"cache_read": 0.028671, "cache_write": 0.179191, "input": 0.143353, "output": 1.433525},
 "alibaba-cn/qwen3.5-122b-a10b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.119773, "output": 0.958184},
 "alibaba-cn/qwen3.5-27b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.08983, "output": 0.718638},
 "alibaba-cn/qwen3.5-35b-a3b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.059887, "output": 0.479092},
 "alibaba-cn/qwen3.5-397b-a17b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.172, "output": 1.032},
 "alibaba-cn/qwen3.5-flash": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.029, "output": 0.287},
 "alibaba-cn/qwen3.5-omni-flash": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.32931, "output": 1.99083},
 "alibaba-cn/qwen3.5-omni-plus": {"cache_read": 0.0, "cache_write": 0.0, "input": 1.047805, "output": 5.987459},
 "alibaba-cn/qwen3.5-plus": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.115, "output": 0.688},
 "alibaba-cn/qwen3.6-27b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.449149, "output": 2.694894},
 "alibaba-cn/qwen3.6-35b-a3b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.269489, "output": 1.616936},
 "alibaba-cn/qwen3.6-flash": {"cache_read": 0.0165, "cache_write": 0.20625, "input": 0.165, "output": 0.99},
 "alibaba-cn/qwen3.6-max-preview": {"cache_read": 0.132, "cache_write": 0.0, "input": 1.32, "output": 7.9},
 "alibaba-cn/qwen3.6-plus": {"cache_read": 0.0276, "cache_write": 0.345, "input": 0.276, "output": 1.651},
 "alibaba-cn/qwen3.7-flash": {"cache_read": 0.005924, "cache_write": 0.03703, "input": 0.02962, "output": 0.1185},
 "alibaba-cn/qwen3.7-max": {"cache_read": 0.33, "cache_write": 2.0625, "input": 1.65, "output": 4.951},
 "alibaba-cn/qwen3.7-plus": {"cache_read": 0.04416, "cache_write": 0.276, "input": 0.2208, "output": 0.8808},
 "alibaba-cn/qwen3.8-flash": {"cache_read": 0.014844, "cache_write": 0.185547, "input": 0.11875, "output": 0.40073},
 "alibaba-cn/qwen3.8-max": {"cache_read": 0.22218, "cache_write": 2.22179, "input": 1.77744, "output": 5.33231},
 "alibaba-cn/qwen3.8-omni-flash": {"cache_read": 0.014, "cache_write": 0.0, "input": 0.113, "output": 0.382},
 "alibaba-cn/qwen4-35b-a3b": {"cache_read": 0.002997, "cache_write": 0.074923, "input": 0.059939, "output": 0.359633},
 "alibaba-cn/qwen4-max": {"cache_read": 0.074858, "cache_write": 1.871454, "input": 1.497163, "output": 4.491489},
 "alibaba-cn/qwq-plus": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.23, "output": 0.574},
 "alibaba/qwen-flash": {"cache_read": 0.01, "cache_write": 0.0625, "input": 0.05, "output": 0.4},
 "alibaba/qwen-flash-character": {"cache_read": 0.01, "cache_write": 0.0, "input": 0.05, "output": 0.4},
 "alibaba/qwen-max": {"cache_read": 0.32, "cache_write": 0.0, "input": 1.6, "output": 6.4},
 "alibaba/qwen-mt-flash": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.16, "output": 0.49},
 "alibaba/qwen-mt-lite": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.12, "output": 0.36},
 "alibaba/qwen-mt-plus": {"cache_read": 0.0, "cache_write": 0.0, "input": 2.46, "output": 7.37},
 "alibaba/qwen-mt-turbo": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.16, "output": 0.49},
 "alibaba/qwen-omni-turbo": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.07, "output": 0.27},
 "alibaba/qwen-plus": {"cache_read": 0.08, "cache_write": 0.5, "input": 0.4, "output": 1.2},
 "alibaba/qwen-plus-character": {"cache_read": 0.1, "cache_write": 0.0, "input": 0.5, "output": 1.4},
 "alibaba/qwen-plus-character-ja": {"cache_read": 0.1, "cache_write": 0.0, "input": 0.5, "output": 1.4},
 "alibaba/qwen-turbo": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.05, "output": 0.2},
 "alibaba/qwen-vl-max": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.8, "output": 3.2},
 "alibaba/qwen-vl-ocr": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.07, "output": 0.16},
 "alibaba/qwen-vl-plus": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.21, "output": 0.63},
 "alibaba/qwen2-5-omni-7b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.1, "output": 0.4},
 "alibaba/qwen3-14b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.35, "output": 1.4},
 "alibaba/qwen3-235b-a22b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.7, "output": 2.8},
 "alibaba/qwen3-32b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.7, "output": 2.8},
 "alibaba/qwen3-8b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.18, "output": 0.7},
 "alibaba/qwen3-coder-30b-a3b-instruct": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.45, "output": 2.25},
 "alibaba/qwen3-coder-480b-a35b-instruct": {"cache_read": 0.0, "cache_write": 0.0, "input": 1.5, "output": 7.5},
 "alibaba/qwen3-coder-flash": {"cache_read": 0.06, "cache_write": 0.375, "input": 0.3, "output": 1.5},
 "alibaba/qwen3-coder-plus": {"cache_read": 0.0, "cache_write": 0.0, "input": 1.0, "output": 5.0},
 "alibaba/qwen3-max": {"cache_read": 0.0, "cache_write": 0.0, "input": 1.2, "output": 6.0},
 "alibaba/qwen3-next-80b-a3b-instruct": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.5, "output": 2.0},
 "alibaba/qwen3-next-80b-a3b-thinking": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.5, "output": 6.0},
 "alibaba/qwen3-omni-flash": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.43, "output": 1.66},
 "alibaba/qwen3-vl-235b-a22b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.7, "output": 2.8},
 "alibaba/qwen3-vl-30b-a3b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.2, "output": 0.8},
 "alibaba/qwen3-vl-plus": {"cache_read": 0.04, "cache_write": 0.25, "input": 0.2, "output": 1.6},
 "alibaba/qwen3.5-122b-a10b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.4, "output": 3.2},
 "alibaba/qwen3.5-27b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.3, "output": 2.4},
 "alibaba/qwen3.5-35b-a3b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.25, "output": 2.0},
 "alibaba/qwen3.5-397b-a17b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.6, "output": 3.6},
 "alibaba/qwen3.5-flash": {"cache_read": 0.01, "cache_write": 0.125, "input": 0.1, "output": 0.4},
 "alibaba/qwen3.5-omni-flash": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.4, "output": 2.2},
 "alibaba/qwen3.5-omni-plus": {"cache_read": 0.0, "cache_write": 0.0, "input": 1.4, "output": 8.3},
 "alibaba/qwen3.5-plus": {"cache_read": 0.0, "cache_write": 0.5, "input": 0.4, "output": 2.4},
 "alibaba/qwen3.6-27b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.6, "output": 3.6},
 "alibaba/qwen3.6-35b-a3b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.375, "output": 2.25},
 "alibaba/qwen3.6-flash": {"cache_read": 0.025, "cache_write": 0.3125, "input": 0.25, "output": 1.5},
 "alibaba/qwen3.6-max-preview": {"cache_read": 0.13, "cache_write": 1.625, "input": 1.3, "output": 7.8},
 "alibaba/qwen3.6-plus": {"cache_read": 0.05, "cache_write": 0.625, "input": 0.5, "output": 3.0},
 "alibaba/qwen3.7-flash": {"cache_read": 0.006, "cache_write": 0.0375, "input": 0.03, "output": 0.13},
 "alibaba/qwen3.7-max": {"cache_read": 0.5, "cache_write": 3.125, "input": 2.5, "output": 7.5},
 "alibaba/qwen3.7-plus": {"cache_read": 0.056, "cache_write": 0.344, "input": 0.276, "output": 1.101},
 "alibaba/qwen3.8-flash": {"cache_read": 0.014, "cache_write": 0.177, "input": 0.113, "output": 0.382},
 "alibaba/qwen3.8-max": {"cache_read": 0.25, "cache_write": 2.5, "input": 2.0, "output": 6.0},
 "alibaba/qwen3.8-omni-flash": {"cache_read": 0.016, "cache_write": 0.0, "input": 0.15, "output": 0.47},
 "alibaba/qwen4-35b-a3b": {"cache_read": 0.003, "cache_write": 0.075, "input": 0.06, "output": 0.36},
 "alibaba/qwen4-max": {"cache_read": 0.071, "cache_write": 1.767, "input": 1.413, "output": 4.24},
 "alibaba/qwq-plus": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.8, "output": 2.4},
 "anthropic/claude-fable-5": {"cache_read": 1.0, "cache_write": 12.5, "input": 10.0, "output": 50.0},
 "anthropic/claude-fable-5-1": {"cache_read": 0.25, "cache_write": 12.5, "input": 10.0, "output": 50.0},
 "anthropic/claude-fable-5-2": {"cache_read": 0.2, "cache_write": 10.0, "input": 8.0, "output": 40.0},
 "anthropic/claude-haiku-4-5": {"cache_read": 0.1, "cache_write": 1.25, "input": 1.0, "output": 5.0},
 "anthropic/claude-haiku-4-5-20251001": {"cache_read": 0.1, "cache_write": 1.25, "input": 1.0, "output": 5.0},
 "anthropic/claude-haiku-5-5": {"cache_read": 0.01, "cache_write": 0.125, "input": 0.1, "output": 0.5},
 "anthropic/claude-opus-4-5": {"cache_read": 0.5, "cache_write": 6.25, "input": 5.0, "output": 25.0},
 "anthropic/claude-opus-4-5-20251101": {"cache_read": 0.5, "cache_write": 6.25, "input": 5.0, "output": 25.0},
 "anthropic/claude-opus-4-6": {"cache_read": 0.5, "cache_write": 6.25, "input": 5.0, "output": 25.0},
 "anthropic/claude-opus-4-7": {"cache_read": 0.5, "cache_write": 6.25, "input": 5.0, "output": 25.0},
 "anthropic/claude-opus-4-8": {"cache_read": 0.5, "cache_write": 6.25, "input": 5.0, "output": 25.0},
 "anthropic/claude-opus-5": {"cache_read": 0.5, "cache_write": 6.25, "input": 5.0, "output": 25.0},
 "anthropic/claude-opus-5-5": {"cache_read": 0.2, "cache_write": 5.0, "input": 4.0, "output": 20.0},
 "anthropic/claude-opus-5-6": {"cache_read": 0.2, "cache_write": 5.0, "input": 4.0, "output": 20.0},
 "anthropic/claude-sonnet-4-5": {"cache_read": 0.3, "cache_write": 3.75, "input": 3.0, "output": 15.0},
 "anthropic/claude-sonnet-4-5-20250929": {"cache_read": 0.3, "cache_write": 3.75, "input": 3.0, "output": 15.0},
 "anthropic/claude-sonnet-4-6": {"cache_read": 0.3, "cache_write": 3.75, "input": 3.0, "output": 15.0},
 "anthropic/claude-sonnet-5": {"cache_read": 0.2, "cache_write": 2.5, "input": 2.0, "output": 10.0},
 "anthropic/claude-sonnet-5-5": {"cache_read": 0.1, "cache_write": 2.5, "input": 2.0, "output": 10.0},
 "anthropic/claude-sonnet-5-6": {"cache_read": 0.1, "cache_write": 2.5, "input": 2.0, "output": 10.0},
 "cohere/c4ai-aya-expanse-32b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.5, "output": 1.5},
 "cohere/command-a-03-2025": {"cache_read": 0.0, "cache_write": 0.0, "input": 2.5, "output": 10.0},
 "cohere/command-a-plus-05-2026": {"cache_read": 0.0, "cache_write": 0.0, "input": 2.5, "output": 10.0},
 "cohere/command-a-reasoning-08-2025": {"cache_read": 0.0, "cache_write": 0.0, "input": 2.5, "output": 10.0},
 "cohere/command-a-translate-08-2025": {"cache_read": 0.0, "cache_write": 0.0, "input": 2.5, "output": 10.0},
 "cohere/command-a-vision-07-2025": {"cache_read": 0.0, "cache_write": 0.0, "input": 2.5, "output": 10.0},
 "cohere/command-r-08-2024": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.15, "output": 0.6},
 "cohere/command-r-plus-08-2024": {"cache_read": 0.0, "cache_write": 0.0, "input": 2.5, "output": 10.0},
 "cohere/command-r7b-12-2024": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0375, "output": 0.15},
 "cohere/command-r7b-arabic-02-2025": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0375, "output": 0.15},
 "cohere/north-mini-code-1-0": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0, "output": 0.0},
 "cohere/north-mini-code-1.0": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0, "output": 0.0},
 "cohere/north-small-translate-09-2026": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0, "output": 0.0},
 "cohere/north-small-translate-1.0": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0, "output": 0.0},
 "deepseek/deepseek-flash": {"cache_read": 0.003, "cache_write": 0.0, "input": 0.15, "output": 0.6},
 "deepseek/deepseek-v4-flash": {"cache_read": 0.003, "cache_write": 0.0, "input": 0.15, "output": 0.6},
 "deepseek/deepseek-v4-flash-vision-exp": {"cache_read": 0.003, "cache_write": 0.0, "input": 0.15, "output": 0.6},
 "deepseek/deepseek-v4-pro": {"cache_read": 0.022, "cache_write": 0.0, "input": 0.66, "output": 1.98},
 "google/deep-research-max-preview-04-2026": {"cache_read": 0.2, "cache_write": 0.0, "input": 2.0, "output": 12.0},
 "google/deep-research-preview-04-2026": {"cache_read": 0.2, "cache_write": 0.0, "input": 2.0, "output": 12.0},
 "google/gemini-2.5-computer-use-preview-10-2025": {"cache_read": 0.0, "cache_write": 0.0, "input": 1.25, "output": 10.0},
 "google/gemini-2.5-flash": {"cache_read": 0.03, "cache_write": 0.0, "input": 0.3, "output": 2.5},
 "google/gemini-2.5-flash-lite": {"cache_read": 0.01, "cache_write": 0.0, "input": 0.1, "output": 0.4},
 "google/gemini-2.5-pro": {"cache_read": 0.15, "cache_write": 0.0, "input": 1.5, "output": 7.5},
 "google/gemini-3-flash-preview": {"cache_read": 0.05, "cache_write": 0.0, "input": 0.5, "output": 3.0},
 "google/gemini-3.1-flash-lite": {"cache_read": 0.025, "cache_write": 0.0, "input": 0.25, "output": 1.5},
 "google/gemini-3.1-flash-lite-preview": {"cache_read": 0.025, "cache_write": 0.0, "input": 0.25, "output": 1.5},
 "google/gemini-3.1-flash-live-preview": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.75, "output": 4.5},
 "google/gemini-3.1-pro-preview": {"cache_read": 0.2, "cache_write": 0.0, "input": 2.0, "output": 12.0},
 "google/gemini-3.1-pro-preview-customtools": {"cache_read": 0.2, "cache_write": 0.0, "input": 2.0, "output": 12.0},
 "google/gemini-3.5-flash": {"cache_read": 0.15, "cache_write": 0.0, "input": 1.5, "output": 7.5},
 "google/gemini-3.5-flash-lite": {"cache_read": 0.03, "cache_write": 0.0, "input": 0.3, "output": 2.5},
 "google/gemini-3.6-flash": {"cache_read": 0.15, "cache_write": 0.0, "input": 1.5, "output": 7.5},
 "google/gemini-3.7-flash": {"cache_read": 0.15, "cache_write": 0.0, "input": 1.5, "output": 7.5},
 "google/gemini-3.8-flash": {"cache_read": 0.15, "cache_write": 0.0, "input": 1.5, "output": 7.5},
 "google/gemini-4-argon": {"cache_read": 0.2, "cache_write": 0.0, "input": 4.0, "output": 20.0},
 "google/gemini-4-carbon": {"cache_read": 0.2, "cache_write": 0.0, "input": 4.0, "output": 20.0},
 "google/gemini-4-hydrogen": {"cache_read": 0.075, "cache_write": 0.0, "input": 1.5, "output": 7.5},
 "google/gemini-4-neon": {"cache_read": 0.15, "cache_write": 0.0, "input": 3.0, "output": 15.0},
 "google/gemini-flash-latest": {"cache_read": 0.15, "cache_write": 0.0, "input": 1.5, "output": 7.5},
 "google/gemini-flash-lite-latest": {"cache_read": 0.03, "cache_write": 0.0, "input": 0.3, "output": 2.5},
 "google/gemini-helium": {"cache_read": 0.075, "cache_write": 0.0, "input": 1.5, "output": 7.5},
 "google/gemini-omni-flash-preview": {"cache_read": 0.0, "cache_write": 0.0, "input": 1.5, "output": 17.5},
 "google/gemini-pro-latest": {"cache_read": 0.2, "cache_write": 0.0, "input": 2.0, "output": 12.0},
 "google/gemma-4-26b-a4b-it": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0, "output": 0.0},
 "google/gemma-4-31b-it": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0, "output": 0.0},
 "google/lyria-3-clip-preview": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0, "output": 0.0},
 "google/lyria-3-pro-preview": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0, "output": 0.0},
 "meta/muse-ember-1.0": {"cache_read": 0.004, "cache_write": 0.0, "input": 0.1, "output": 0.5},
 "meta/muse-ember-1.1": {"cache_read": 0.002, "cache_write": 0.0, "input": 0.07, "output": 0.35},
 "meta/muse-spark-1.1": {"cache_read": 0.15, "cache_write": 0.0, "input": 1.25, "output": 4.25},
 "meta/muse-spark-1.2": {"cache_read": 0.15, "cache_write": 0.0, "input": 1.25, "output": 4.25},
 "meta/muse-spark-1.2-contributor": {"cache_read": 0.002, "cache_write": 0.0, "input": 0.1, "output": 0.2},
 "meta/muse-spark-1.3": {"cache_read": 0.15, "cache_write": 0.0, "input": 1.25, "output": 4.25},
 "meta/muse-spark-1.3-contributor": {"cache_read": 0.002, "cache_write": 0.0, "input": 0.1, "output": 0.2},
 "meta/muse-wonder-1.0": {"cache_read": 0.2, "cache_write": 0.0, "input": 4.0, "output": 20.0},
 "minimax-cn/deepseek-flash": {"cache_read": 0.003, "cache_write": 0.0, "input": 0.1498, "output": 0.5993},
 "minimax-cn/minimax-m2": {"cache_read": 0.0314, "cache_write": 0.3922, "input": 0.3137, "output": 1.2549},
 "minimax-cn/minimax-m2.1": {"cache_read": 0.0314, "cache_write": 0.3922, "input": 0.3137, "output": 1.2549},
 "minimax-cn/minimax-m2.5": {"cache_read": 0.0314, "cache_write": 0.3922, "input": 0.3137, "output": 1.2549},
 "minimax-cn/minimax-m2.5-highspeed": {"cache_read": 0.0314, "cache_write": 0.3922, "input": 0.6275, "output": 2.5098},
 "minimax-cn/minimax-m2.7": {"cache_read": 0.0627, "cache_write": 0.3922, "input": 0.3137, "output": 1.2549},
 "minimax-cn/minimax-m2.7-highspeed": {"cache_read": 0.0627, "cache_write": 0.3922, "input": 0.6275, "output": 2.5098},
 "minimax-cn/minimax-m3": {"cache_read": 0.0627, "cache_write": 0.0, "input": 0.3137, "output": 1.2549},
 "minimax-cn/minimax-m3.1-flash": {"cache_read": 0.0149, "cache_write": 0.0, "input": 0.1494, "output": 0.5976},
 "minimax-cn/minimax-m4": {"cache_read": 0.0449, "cache_write": 0.0, "input": 0.7491, "output": 2.9963},
 "minimax-cn/minimax-m4-highspeed": {"cache_read": 0.0899, "cache_write": 0.0, "input": 1.4981, "output": 5.9925},
 "minimax/deepseek-flash": {"cache_read": 0.003, "cache_write": 0.0, "input": 0.15, "output": 0.6},
 "minimax/minimax-m2": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.3, "output": 1.2},
 "minimax/minimax-m2.1": {"cache_read": 0.03, "cache_write": 0.375, "input": 0.3, "output": 1.2},
 "minimax/minimax-m2.5": {"cache_read": 0.03, "cache_write": 0.375, "input": 0.3, "output": 1.2},
 "minimax/minimax-m2.5-highspeed": {"cache_read": 0.03, "cache_write": 0.375, "input": 0.6, "output": 2.4},
 "minimax/minimax-m2.7": {"cache_read": 0.06, "cache_write": 0.375, "input": 0.3, "output": 1.2},
 "minimax/minimax-m2.7-highspeed": {"cache_read": 0.06, "cache_write": 0.375, "input": 0.6, "output": 2.4},
 "minimax/minimax-m3": {"cache_read": 0.06, "cache_write": 0.0, "input": 0.3, "output": 1.2},
 "minimax/minimax-m3.1-flash": {"cache_read": 0.015, "cache_write": 0.0, "input": 0.15, "output": 0.6},
 "minimax/minimax-m4": {"cache_read": 0.05, "cache_write": 0.0, "input": 0.8, "output": 3.1},
 "minimax/minimax-m4-highspeed": {"cache_read": 0.1, "cache_write": 0.0, "input": 1.6, "output": 6.2},
 "mistral/codestral-2508": {"cache_read": 0.03, "cache_write": 0.0, "input": 0.3, "output": 0.9},
 "mistral/codestral-latest": {"cache_read": 0.03, "cache_write": 0.0, "input": 0.3, "output": 0.9},
 "mistral/deepseek-v4-1-flash-1017": {"cache_read": 0.007, "cache_write": 0.0, "input": 0.3, "output": 1.2},
 "mistral/devstral-2512": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.4, "output": 2.0},
 "mistral/devstral-latest": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.4, "output": 2.0},
 "mistral/devstral-medium-latest": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.4, "output": 2.0},
 "mistral/glm-5-2": {"cache_read": 0.14, "cache_write": 0.0, "input": 1.4, "output": 4.4},
 "mistral/labs-devstral-small-2512": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0, "output": 0.0},
 "mistral/labs-leanstral-1-5-1": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0, "output": 0.0},
 "mistral/magistral-medium-latest": {"cache_read": 0.15, "cache_write": 0.0, "input": 1.5, "output": 7.5},
 "mistral/ministral-14b-2512": {"cache_read": 0.02, "cache_write": 0.0, "input": 0.2, "output": 0.2},
 "mistral/ministral-14b-latest": {"cache_read": 0.02, "cache_write": 0.0, "input": 0.2, "output": 0.2},
 "mistral/ministral-3b-2512": {"cache_read": 0.01, "cache_write": 0.0, "input": 0.1, "output": 0.1},
 "mistral/ministral-3b-latest": {"cache_read": 0.01, "cache_write": 0.0, "input": 0.1, "output": 0.1},
 "mistral/ministral-8b-2512": {"cache_read": 0.015, "cache_write": 0.0, "input": 0.15, "output": 0.15},
 "mistral/ministral-8b-latest": {"cache_read": 0.015, "cache_write": 0.0, "input": 0.15, "output": 0.15},
 "mistral/mistral-5-flash": {"cache_read": 0.025, "cache_write": 0.0, "input": 0.21, "output": 0.6},
 "mistral/mistral-5-nano": {"cache_read": 0.0125, "cache_write": 0.0, "input": 0.105, "output": 0.3},
 "mistral/mistral-large-2512": {"cache_read": 0.05, "cache_write": 0.0, "input": 0.5, "output": 1.5},
 "mistral/mistral-large-4": {"cache_read": 0.07, "cache_write": 0.0, "input": 0.7, "output": 2.1},
 "mistral/mistral-large-4-0-8": {"cache_read": 0.07, "cache_write": 0.0, "input": 0.7, "output": 2.1},
 "mistral/mistral-large-latest": {"cache_read": 0.07, "cache_write": 0.0, "input": 0.7, "output": 2.1},
 "mistral/mistral-medium-2505": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.4, "output": 2.0},
 "mistral/mistral-medium-2508": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.4, "output": 2.0},
 "mistral/mistral-medium-2604": {"cache_read": 0.15, "cache_write": 0.0, "input": 1.5, "output": 7.5},
 "mistral/mistral-medium-latest": {"cache_read": 0.15, "cache_write": 0.0, "input": 1.5, "output": 7.5},
 "mistral/mistral-small-2506": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.1, "output": 0.3},
 "mistral/mistral-small-2603": {"cache_read": 0.015, "cache_write": 0.0, "input": 0.15, "output": 0.6},
 "mistral/mistral-small-latest": {"cache_read": 0.015, "cache_write": 0.0, "input": 0.15, "output": 0.6},
 "mistral/open-mistral-nemo": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.15, "output": 0.15},
 "mistral/pixtral-12b": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.15, "output": 0.15},
 "mistral/voxtral-small-2507": {"cache_read": 0.01, "cache_write": 0.0, "input": 0.1, "output": 0.3},
 "mistral/voxtral-small-latest": {"cache_read": 0.01, "cache_write": 0.0, "input": 0.1, "output": 0.3},
 "mistral/zai-glm-5-2": {"cache_read": 0.14, "cache_write": 0.0, "input": 1.4, "output": 4.4},
 "mistral/zai-glm-5-3": {"cache_read": 0.14, "cache_write": 0.0, "input": 1.4, "output": 4.4},
 "mistral/zai-glm-5-3-flash": {"cache_read": 0.03, "cache_write": 0.0, "input": 0.15, "output": 0.5},
 "mistral/zai-glm-5-4": {"cache_read": 0.18, "cache_write": 0.0, "input": 1.4, "output": 4.4},
 "moonshotai-cn/kimi-k2.6": {"cache_read": 0.1643, "cache_write": 0.0, "input": 0.9711, "output": 4.0337},
 "moonshotai-cn/kimi-k2.7-code": {"cache_read": 0.1942, "cache_write": 0.0, "input": 0.9711, "output": 4.0337},
 "moonshotai-cn/kimi-k2.7-code-highspeed": {"cache_read": 0.3884, "cache_write": 0.0, "input": 1.9421, "output": 8.0673},
 "moonshotai-cn/kimi-k3": {"cache_read": 0.2988, "cache_write": 2.9879, "input": 2.9879, "output": 14.9395},
 "moonshotai-cn/kimi-k3.1-pro": {"cache_read": 0.1944, "cache_write": 1.9437, "input": 1.9437, "output": 10.1671},
 "moonshotai-cn/kimi-k3.1-pro-highspeed": {"cache_read": 0.1944, "cache_write": 3.8874, "input": 3.8874, "output": 20.3342},
 "moonshotai-cn/kimi-k3.2-flash": {"cache_read": 0.006, "cache_write": 0.2991, "input": 0.2991, "output": 1.1966},
 "moonshotai/kimi-for-coding": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0, "output": 0.0},
 "moonshotai/kimi-k2.6": {"cache_read": 0.16, "cache_write": 0.0, "input": 0.95, "output": 4.0},
 "moonshotai/kimi-k2.7-code": {"cache_read": 0.19, "cache_write": 0.0, "input": 0.95, "output": 4.0},
 "moonshotai/kimi-k2.7-code-highspeed": {"cache_read": 0.38, "cache_write": 0.0, "input": 1.9, "output": 8.0},
 "moonshotai/kimi-k3": {"cache_read": 0.3, "cache_write": 3.0, "input": 3.0, "output": 15.0},
 "moonshotai/kimi-k3.1-pro": {"cache_read": 0.2, "cache_write": 2.0, "input": 2.0, "output": 10.0},
 "moonshotai/kimi-k3.1-pro-highspeed": {"cache_read": 0.2, "cache_write": 4.0, "input": 4.0, "output": 20.0},
 "moonshotai/kimi-k3.2-flash": {"cache_read": 0.006, "cache_write": 0.3, "input": 0.3, "output": 1.2},
 "openai/gpt-3.5-turbo": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.5, "output": 1.5},
 "openai/gpt-4": {"cache_read": 0.0, "cache_write": 0.0, "input": 30.0, "output": 60.0},
 "openai/gpt-4-turbo": {"cache_read": 0.0, "cache_write": 0.0, "input": 10.0, "output": 30.0},
 "openai/gpt-4.1": {"cache_read": 0.5, "cache_write": 0.0, "input": 2.0, "output": 8.0},
 "openai/gpt-4.1-mini": {"cache_read": 0.1, "cache_write": 0.0, "input": 0.4, "output": 1.6},
 "openai/gpt-4.1-nano": {"cache_read": 0.025, "cache_write": 0.0, "input": 0.1, "output": 0.4},
 "openai/gpt-4o": {"cache_read": 1.25, "cache_write": 0.0, "input": 2.5, "output": 10.0},
 "openai/gpt-4o-2024-05-13": {"cache_read": 0.0, "cache_write": 0.0, "input": 5.0, "output": 15.0},
 "openai/gpt-4o-2024-08-06": {"cache_read": 1.25, "cache_write": 0.0, "input": 2.5, "output": 10.0},
 "openai/gpt-4o-2024-11-20": {"cache_read": 1.25, "cache_write": 0.0, "input": 2.5, "output": 10.0},
 "openai/gpt-4o-mini": {"cache_read": 0.075, "cache_write": 0.0, "input": 0.15, "output": 0.6},
 "openai/gpt-5": {"cache_read": 0.125, "cache_write": 0.0, "input": 1.25, "output": 10.0},
 "openai/gpt-5-mini": {"cache_read": 0.025, "cache_write": 0.0, "input": 0.25, "output": 2.0},
 "openai/gpt-5-nano": {"cache_read": 0.005, "cache_write": 0.0, "input": 0.05, "output": 0.4},
 "openai/gpt-5-pro": {"cache_read": 0.0, "cache_write": 0.0, "input": 15.0, "output": 120.0},
 "openai/gpt-5.1": {"cache_read": 0.125, "cache_write": 0.0, "input": 1.25, "output": 10.0},
 "openai/gpt-5.2": {"cache_read": 0.175, "cache_write": 0.0, "input": 1.75, "output": 14.0},
 "openai/gpt-5.2-pro": {"cache_read": 0.0, "cache_write": 0.0, "input": 21.0, "output": 168.0},
 "openai/gpt-5.3-codex": {"cache_read": 0.175, "cache_write": 0.0, "input": 1.75, "output": 14.0},
 "openai/gpt-5.3-codex-spark": {"cache_read": 0.175, "cache_write": 0.0, "input": 1.75, "output": 14.0},
 "openai/gpt-5.4": {"cache_read": 0.25, "cache_write": 0.0, "input": 2.5, "output": 15.0},
 "openai/gpt-5.4-mini": {"cache_read": 0.075, "cache_write": 0.0, "input": 0.75, "output": 4.5},
 "openai/gpt-5.4-nano": {"cache_read": 0.02, "cache_write": 0.0, "input": 0.2, "output": 1.25},
 "openai/gpt-5.4-pro": {"cache_read": 0.0, "cache_write": 0.0, "input": 30.0, "output": 180.0},
 "openai/gpt-5.5": {"cache_read": 0.5, "cache_write": 0.0, "input": 5.0, "output": 30.0},
 "openai/gpt-5.5-pro": {"cache_read": 0.0, "cache_write": 0.0, "input": 30.0, "output": 180.0},
 "openai/gpt-5.6": {"cache_read": 0.5, "cache_write": 6.25, "input": 5.0, "output": 30.0},
 "openai/gpt-5.6-luna": {"cache_read": 0.02, "cache_write": 0.25, "input": 0.2, "output": 1.2},
 "openai/gpt-5.6-sol": {"cache_read": 0.5, "cache_write": 6.25, "input": 5.0, "output": 30.0},
 "openai/gpt-5.6-terra": {"cache_read": 0.2, "cache_write": 2.5, "input": 2.0, "output": 12.0},
 "openai/gpt-6-astra": {"cache_read": 1.0, "cache_write": 12.5, "input": 10.0, "output": 50.0},
 "openai/gpt-6-astra-healthcare": {"cache_read": 1.0, "cache_write": 0.0, "input": 10.0, "output": 50.0},
 "openai/gpt-6-luna": {"cache_read": 0.01, "cache_write": 0.125, "input": 0.1, "output": 0.5},
 "openai/gpt-6-luna-healthcare": {"cache_read": 0.01, "cache_write": 0.125, "input": 0.1, "output": 0.5},
 "openai/gpt-6-sol": {"cache_read": 0.2, "cache_write": 2.5, "input": 2.0, "output": 10.0},
 "openai/gpt-6.1-sol": {"cache_read": 0.1, "cache_write": 2.5, "input": 2.0, "output": 10.0},
 "openai/gpt-6.1-sol-healthcare": {"cache_read": 0.1, "cache_write": 0.0, "input": 2.0, "output": 10.0},
 "openai/gpt-6.1-terra": {"cache_read": 0.05, "cache_write": 1.25, "input": 1.0, "output": 5.0},
 "openai/gpt-6.1-terra-healthcare": {"cache_read": 0.05, "cache_write": 1.25, "input": 1.0, "output": 5.0},
 "openai/gpt-6.2-astra": {"cache_read": 0.4, "cache_write": 10.0, "input": 8.0, "output": 40.0},
 "openai/gpt-6.2-astra-healthcare": {"cache_read": 0.4, "cache_write": 10.0, "input": 8.0, "output": 40.0},
 "openai/gpt-6.2-sol": {"cache_read": 0.1, "cache_write": 2.5, "input": 2.0, "output": 10.0},
 "openai/gpt-6.2-sol-healthcare": {"cache_read": 0.1, "cache_write": 2.5, "input": 2.0, "output": 10.0},
 "openai/gpt-6.3-astra": {"cache_read": 0.4, "cache_write": 10.0, "input": 8.0, "output": 40.0},
 "openai/gpt-6.3-astra-healthcare": {"cache_read": 0.4, "cache_write": 10.0, "input": 8.0, "output": 40.0},
 "openai/gpt-daybreak-blue-latest": {"cache_read": 0.5, "cache_write": 6.25, "input": 5.0, "output": 30.0},
 "openai/gpt-daybreak-red-latest": {"cache_read": 1.25, "cache_write": 15.625, "input": 12.5, "output": 75.0},
 "openai/o1": {"cache_read": 7.5, "cache_write": 0.0, "input": 15.0, "output": 60.0},
 "openai/o1-pro": {"cache_read": 0.0, "cache_write": 0.0, "input": 150.0, "output": 600.0},
 "openai/o3": {"cache_read": 0.5, "cache_write": 0.0, "input": 2.0, "output": 8.0},
 "openai/o3-mini": {"cache_read": 0.55, "cache_write": 0.0, "input": 1.1, "output": 4.4},
 "openai/o3-pro": {"cache_read": 0.0, "cache_write": 0.0, "input": 20.0, "output": 80.0},
 "openai/o4-mini": {"cache_read": 0.275, "cache_write": 0.0, "input": 1.1, "output": 4.4},
 "r4/deepseek-v4.1-flash": {"cache_read": 0.003, "cache_write": 0.0, "input": 0.15, "output": 0.6},
 "r4/deepseek-v4.1-flash-fast": {"cache_read": 0.06, "cache_write": 0.0, "input": 1.2, "output": 6.0},
 "r4/deepseek-v4.1-flash-ultrafast": {"cache_read": 0.072, "cache_write": 0.0, "input": 3.6, "output": 14.4},
 "stepfun/deepseek-v4.1-flash": {"cache_read": 0.00298, "cache_write": 0.0, "input": 0.14898, "output": 0.59591},
 "stepfun/step-1o-turbo-vision": {"cache_read": 0.074858, "cache_write": 0.0, "input": 0.37429, "output": 1.1977},
 "stepfun/step-3.5-flash": {"cache_read": 0.02092, "cache_write": 0.0, "input": 0.10461, "output": 0.31384},
 "stepfun/step-3.5-flash-2603": {"cache_read": 0.02092, "cache_write": 0.0, "input": 0.10461, "output": 0.31384},
 "stepfun/step-3.7-flash": {"cache_read": 0.04035, "cache_write": 0.0, "input": 0.20175, "output": 1.21052},
 "stepfun/step-5": {"cache_read": 0.10504, "cache_write": 0.0, "input": 1.05043, "output": 3.00124},
 "stepfun/step-5-preview": {"cache_read": 0.10461, "cache_write": 0.0, "input": 1.04613, "output": 2.98895},
 "tencent-tokenhub/hy-mt3-lite": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.044, "output": 0.177},
 "tencent-tokenhub/hy-mt3-plus": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.074, "output": 0.295},
 "tencent-tokenhub/hy-mt3-pro": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.074, "output": 0.295},
 "tencent-tokenhub/hy3": {"cache_read": 0.033, "cache_write": 0.0, "input": 0.132, "output": 0.528},
 "tencent-tokenhub/hy4": {"cache_read": 0.042, "cache_write": 0.0, "input": 0.834, "output": 2.501},
 "tencent-tokenhub/hy4-flash": {"cache_read": 0.003, "cache_write": 0.0, "input": 0.07, "output": 0.281},
 "tencent/hy-mt2-lite": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.044, "output": 0.177},
 "tencent/hy-mt2-plus": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.074, "output": 0.295},
 "tencent/hy-mt2-pro": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.074, "output": 0.295},
 "tencent/hy4.1-flash": {"cache_read": 0.003, "cache_write": 0.0, "input": 0.07, "output": 0.281},
 "volcengine/doubao-seed-1-6-251015": {"cache_read": 0.02375, "cache_write": 0.0, "input": 0.11875, "output": 1.18747},
 "volcengine/doubao-seed-1-6-flash-250828": {"cache_read": 0.00445, "cache_write": 0.0, "input": 0.02227, "output": 0.22265},
 "volcengine/doubao-seed-1-6-vision-250815": {"cache_read": 0.02375, "cache_write": 0.0, "input": 0.11875, "output": 1.18747},
 "volcengine/doubao-seed-1-8-251228": {"cache_read": 0.02375, "cache_write": 0.0, "input": 0.11875, "output": 1.18747},
 "volcengine/doubao-seed-2-0-code-preview-260215": {"cache_read": 0.095, "cache_write": 0.0, "input": 0.47499, "output": 2.37494},
 "volcengine/doubao-seed-2-0-lite-260428": {"cache_read": 0.01781, "cache_write": 0.0, "input": 0.08906, "output": 0.53436},
 "volcengine/doubao-seed-2-0-mini-260428": {"cache_read": 0.00594, "cache_write": 0.0, "input": 0.02969, "output": 0.29687},
 "volcengine/doubao-seed-2-0-pro-260215": {"cache_read": 0.095, "cache_write": 0.0, "input": 0.47499, "output": 2.37494},
 "volcengine/doubao-seed-2-1-lite-260915": {"cache_read": 0.02395, "cache_write": 0.0, "input": 0.11977, "output": 0.40423},
 "volcengine/doubao-seed-2-1-pro-260628": {"cache_read": 0.17812, "cache_write": 0.0, "input": 0.8906, "output": 4.45301},
 "volcengine/doubao-seed-2-1-pro-260915": {"cache_read": 0.17966, "cache_write": 0.0, "input": 0.8983, "output": 4.49149},
 "volcengine/doubao-seed-2-1-turbo-260628": {"cache_read": 0.08906, "cache_write": 0.0, "input": 0.4453, "output": 2.22651},
 "volcengine/doubao-seed-2-2-turbo-261215": {"cache_read": 0.02238, "cache_write": 0.0, "input": 0.44765, "output": 2.23823},
 "volcengine/doubao-seed-character-251128": {"cache_read": 0.02383, "cache_write": 0.0, "input": 0.11917, "output": 0.29793},
 "volcengine/doubao-seed-character-260628": {"cache_read": 0.02375, "cache_write": 0.0, "input": 0.11875, "output": 0.29687},
 "volcengine/doubao-seed-evolving": {"cache_read": 0.02238, "cache_write": 0.0, "input": 0.44765, "output": 2.23823},
 "volcengine/doubao-seed-translation-250915": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.17989, "output": 0.53966},
 "xai/grok-4-fast-non-reasoning": {"cache_read": 0.05, "cache_write": 0.0, "input": 0.2, "output": 0.5},
 "xai/grok-4-fast-reasoning": {"cache_read": 0.05, "cache_write": 0.0, "input": 0.2, "output": 0.5},
 "xai/grok-4.20-0309-non-reasoning": {"cache_read": 0.2, "cache_write": 0.0, "input": 1.25, "output": 2.5},
 "xai/grok-4.20-0309-reasoning": {"cache_read": 0.2, "cache_write": 0.0, "input": 1.25, "output": 2.5},
 "xai/grok-4.20-multi-agent": {"cache_read": 0.2, "cache_write": 0.0, "input": 1.25, "output": 2.5},
 "xai/grok-4.20-multi-agent-0309": {"cache_read": 0.2, "cache_write": 0.0, "input": 1.25, "output": 2.5},
 "xai/grok-4.20-non-reasoning": {"cache_read": 0.2, "cache_write": 0.0, "input": 1.25, "output": 2.5},
 "xai/grok-4.20-reasoning": {"cache_read": 0.2, "cache_write": 0.0, "input": 1.25, "output": 2.5},
 "xai/grok-4.3": {"cache_read": 0.2, "cache_write": 0.0, "input": 1.25, "output": 2.5},
 "xai/grok-4.5": {"cache_read": 0.3, "cache_write": 0.0, "input": 2.0, "output": 6.0},
 "xai/grok-4.6": {"cache_read": 0.5, "cache_write": 0.0, "input": 2.0, "output": 6.0},
 "xai/grok-4.7": {"cache_read": 0.5, "cache_write": 0.0, "input": 2.0, "output": 6.0},
 "xai/grok-build-0.1": {"cache_read": 0.2, "cache_write": 0.0, "input": 1.0, "output": 2.0},
 "xiaomi/mimo-v2.5": {"cache_read": 0.0028, "cache_write": 0.0, "input": 0.14, "output": 0.28},
 "xiaomi/mimo-v2.5-pro": {"cache_read": 0.0036, "cache_write": 0.0, "input": 0.435, "output": 0.87},
 "xiaomi/mimo-v2.5-pro-ultraspeed": {"cache_read": 0.0108, "cache_write": 0.0, "input": 1.305, "output": 2.61},
 "xiaomi/mimo-v2.6-flash": {"cache_read": 0.0028, "cache_write": 0.0, "input": 0.14, "output": 0.28},
 "xiaomi/mimo-v2.6-pro": {"cache_read": 0.0036, "cache_write": 0.0, "input": 0.435, "output": 0.87},
 "xiaomi/mimo-v2.6-pro-ultraspeed": {"cache_read": 0.036, "cache_write": 0.0, "input": 4.35, "output": 8.7},
 "zai/glm-4-32b-0414-128k": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.1, "output": 0.1},
 "zai/glm-4.5": {"cache_read": 0.11, "cache_write": 0.0, "input": 0.6, "output": 2.2},
 "zai/glm-4.5-air": {"cache_read": 0.03, "cache_write": 0.0, "input": 0.2, "output": 1.1},
 "zai/glm-4.5-flash": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0, "output": 0.0},
 "zai/glm-4.5v": {"cache_read": 0.11, "cache_write": 0.0, "input": 0.6, "output": 1.8},
 "zai/glm-4.6": {"cache_read": 0.11, "cache_write": 0.0, "input": 0.6, "output": 2.2},
 "zai/glm-4.6v": {"cache_read": 0.05, "cache_write": 0.0, "input": 0.3, "output": 0.9},
 "zai/glm-4.6v-flash": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0, "output": 0.0},
 "zai/glm-4.7": {"cache_read": 0.11, "cache_write": 0.0, "input": 0.6, "output": 2.2},
 "zai/glm-4.7-flash": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0, "output": 0.0},
 "zai/glm-4.7-flashx": {"cache_read": 0.01, "cache_write": 0.0, "input": 0.07, "output": 0.4},
 "zai/glm-5": {"cache_read": 0.2, "cache_write": 0.0, "input": 1.0, "output": 3.2},
 "zai/glm-5-turbo": {"cache_read": 0.24, "cache_write": 0.0, "input": 1.2, "output": 4.0},
 "zai/glm-5.1": {"cache_read": 0.26, "cache_write": 0.0, "input": 1.4, "output": 4.4},
 "zai/glm-5.2": {"cache_read": 0.26, "cache_write": 0.0, "input": 1.4, "output": 4.4},
 "zai/glm-5.2-highspeed": {"cache_read": 0.26, "cache_write": 0.0, "input": 1.4, "output": 4.4},
 "zai/glm-5.3": {"cache_read": 0.26, "cache_write": 0.0, "input": 1.4, "output": 4.4},
 "zai/glm-5.3-flash": {"cache_read": 0.03, "cache_write": 0.0, "input": 0.15, "output": 0.5},
 "zai/glm-5.3-flashx": {"cache_read": 0.075, "cache_write": 0.0, "input": 0.37, "output": 1.25},
 "zai/glm-5.3-flashx-legal": {"cache_read": 0.075, "cache_write": 0.0, "input": 0.37, "output": 1.25},
 "zai/glm-5.3-highspeed": {"cache_read": 0.26, "cache_write": 0.0, "input": 1.4, "output": 4.4},
 "zai/glm-5.4": {"cache_read": 0.26, "cache_write": 0.0, "input": 1.4, "output": 4.4},
 "zai/glm-5v-turbo": {"cache_read": 0.24, "cache_write": 0.0, "input": 1.2, "output": 4.0},
 "zhipuai/glm-4.5": {"cache_read": 0.11, "cache_write": 0.0, "input": 0.6, "output": 2.2},
 "zhipuai/glm-4.5-air": {"cache_read": 0.0239, "cache_write": 0.0, "input": 0.11952, "output": 0.89637},
 "zhipuai/glm-4.5-flash": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0, "output": 0.0},
 "zhipuai/glm-4.5v": {"cache_read": 0.05976, "cache_write": 0.0, "input": 0.29879, "output": 0.89637},
 "zhipuai/glm-4.6": {"cache_read": 0.11, "cache_write": 0.0, "input": 0.6, "output": 2.2},
 "zhipuai/glm-4.6v": {"cache_read": 0.02988, "cache_write": 0.0, "input": 0.1494, "output": 0.44819},
 "zhipuai/glm-4.6v-flash": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0, "output": 0.0},
 "zhipuai/glm-4.7": {"cache_read": 0.08964, "cache_write": 0.0, "input": 0.44819, "output": 2.09153},
 "zhipuai/glm-4.7-flash": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0, "output": 0.0},
 "zhipuai/glm-4.7-flashx": {"cache_read": 0.01494, "cache_write": 0.0, "input": 0.0747, "output": 0.44819},
 "zhipuai/glm-5": {"cache_read": 0.1494, "cache_write": 0.0, "input": 0.59758, "output": 2.68911},
 "zhipuai/glm-5.1": {"cache_read": 0.19421, "cache_write": 0.0, "input": 0.89637, "output": 3.58548},
 "zhipuai/glm-5.2": {"cache_read": 0.29879, "cache_write": 0.0, "input": 1.19516, "output": 4.18306},
 "zhipuai/glm-5.2-highspeed": {"cache_read": 0.29879, "cache_write": 0.0, "input": 1.19516, "output": 4.18306},
 "zhipuai/glm-5.3": {"cache_read": 0.29879, "cache_write": 0.0, "input": 1.19516, "output": 4.18306},
 "zhipuai/glm-5.3-flash": {"cache_read": 0.03436, "cache_write": 0.0, "input": 0.11952, "output": 0.41831},
 "zhipuai/glm-5.3-flashx": {"cache_read": 0.08516, "cache_write": 0.0, "input": 0.29879, "output": 1.04577},
 "zhipuai/glm-5.3-flashx-legal": {"cache_read": 0.08534, "cache_write": 0.0, "input": 0.29943, "output": 1.04801},
 "zhipuai/glm-5.3-highspeed": {"cache_read": 0.29879, "cache_write": 0.0, "input": 1.19516, "output": 4.18306},
 "zhipuai/glm-5.4": {"cache_read": 0.29879, "cache_write": 0.0, "input": 1.19516, "output": 4.18306},
 "zhipuai/glm-5v-turbo": {"cache_read": 0.17927, "cache_write": 0.0, "input": 0.74698, "output": 3.28669},
}
PRICING_META = {"count": 410, "note": "models.dev 官方渠道增量同步；人工纠错与非 models.dev 来源（腾讯官方价目、xAI 跨渠道、kimi-for-coding 免费档）走脚本 OVERRIDES；上游渠道清零不覆盖非零旧值（merge_zero_guard）；*-highspeed 按同厂基础模型派生牌价；R4 Coder 中转价按 GET /v1/models 补充（2026-11-17）", "source": "https://models.dev/api.json", "synced_at": "2026-12-29"}
# END PRICING DATA
# ---------------------------------------------------------------------------


# ---- 匹配：模型名(裸名，大小写不敏感) → 四价 ----
# 命中层级只用消费方既有词表 exact/fuzzy/default（zusage 按 !=exact 挂 cost_fuzzy、
# 按 in(exact,fuzzy) 入计价覆盖；wb 按 default 判不可得），免费档记 exact（$0 即
# 牌价），-fast 乘数档记 fuzzy（有效估算）。匹配前两侧（查询名与表键）都做
# _canonical 拼写折叠：厂商路径取末段、截断首个冒号变体（glm-5.3:free）、[_\s]→-、
# 版本点/字母 p 折叠为 -（hy4.1/hy4p1≈hy4-1）、剥末段 6/8 位快照日期（Ark 260910、
# claude -20251001；4 位 -2507 与破折号日期 -2024-08-06 是自家模型不剥，与 magpie
# SameModel 同口径）。归一解决的中转改名类：fireworks hy4p1-flash、Ark
# deepseek-v4-1-flash-261214、doubao 新日期快照、点划互拼（grok-4-7）、下划线拼法、
# @cf/ 多段路径等。
_IDX_LOCK = threading.Lock()
_IDX = None      # {"qual": 归一全限定键→(原键,价), "bare": 归一裸名→[(provider, 原裸名, 价)]}，随表代际重建
_IDX_GEN = -1
_GEN = 0         # 合并表代际（覆盖层变化时递增）

_PROVIDER_HINTS = (
    # 按 provider_id 子串给出同厂 provider 优先序（account:bigmodel-* → 智谱国内牌价）
    ("bigmodel", ("zhipuai", "zai")),
    ("zhipu", ("zhipuai", "zai")),
    ("zai", ("zai", "zhipuai")),
    ("moonshot", ("moonshotai",)),
    ("kimi", ("moonshotai",)),
    ("minimax", ("minimax",)),
    ("deepseek", ("deepseek",)),
    ("anthropic", ("anthropic",)),
    ("openai", ("openai",)),
    ("google", ("google",)),
    ("gemini", ("google",)),
    ("alibaba", ("alibaba", "alibaba-cn")),
    ("qwen", ("alibaba", "alibaba-cn")),
    ("xiaomi", ("xiaomi",)),
    ("stepfun", ("stepfun",)),
    ("grok", ("xai",)),
    ("xai", ("xai",)),
)


def _hint_providers(provider_id):
    pid = (provider_id or "").lower()
    for token, provs in _PROVIDER_HINTS:
        if token in pid:
            return provs
    return ()


def _valid_ymd(y, m, d):
    return 1 <= m <= 12 and 1 <= d <= calendar.monthrange(y, m)[1]


def _is_snapshot_date(seg):
    """末段是否快照日期：8 位 20YYMMDD 或 6 位 YYMMDD（YY 23–39，与 magpie
    snapshotDate 同口径）；4 位（qwen -2507）与破折号日期（gpt-4o-2024-08-06）
    是自家模型，不在此列。"""
    if not (seg.isascii() and seg.isdigit()):
        return False
    if len(seg) == 8 and seg.startswith("20"):
        return _valid_ymd(int(seg[:4]), int(seg[4:6]), int(seg[6:]))
    if len(seg) == 6 and 23 <= int(seg[:2]) <= 39:
        return _valid_ymd(2000 + int(seg[:2]), int(seg[2:4]), int(seg[4:]))
    return False


def _canonical(s):
    """表键/查询名共用的拼写折叠（小写入）→ 归一键：厂商路径取末段、截断首个
    冒号变体、[_\\s]→-、digit.数字/digit p digit 折叠为 -、剥末段快照日期。"""
    s = s.rsplit("/", 1)[-1]
    i = s.find(":")
    if i > 0:
        s = s[:i]
    if "_" in s or " " in s:
        s = re.sub(r"[\s_]+", "-", s)
    if "." in s or "p" in s:
        out = []
        for i, c in enumerate(s):
            if c in ".p" and 0 < i < len(s) - 1 and s[i - 1].isdigit() and s[i + 1].isdigit():
                c = "-"
            out.append(c)
        s = "".join(out)
    parts = s.split("-")
    if len(parts) > 1 and _is_snapshot_date(parts[-1]):
        parts.pop()
        s = "-".join(parts)
    return s


def _hy_free(raw):
    """腾讯 hy<版本>-free 免费档（opencode zen 的 hy4-flash-free 等按 $0 服务）：
    去路径后 hy+数字且以 -free 结尾（与 magpie hyFree 同口径）。"""
    if not raw.endswith("-free"):
        return False
    last = raw.rsplit("/", 1)[-1][: -len("-free")]
    return len(last) > 2 and last.startswith("hy") and last[2].isdigit()


# 整名别名（归一后裸名 → 归一键）：magpie 有同名特例的少数 id
_ALIASES = {
    "codex-auto-review": "gpt-5-6-luna",   # OpenAI rate card：按 gpt-5.6-luna 计
    "k3": "kimi-k3",                       # Kimi Code 会话裸短 id
    "k3-256k": "kimi-k3",
}

# 官方高速档倍数（-fast 且基础键精确命中时放大；键为归一形）。来源：各厂官方
# fast-mode 牌价（claude opus 系 2x、gpt-5.5 2.5x、gpt-5.4 系 2x）与 azure/kilo
# 渠道实挂牌核对（claude-fable-5-2-fast 16/80＝基础 8/40 的 2x，2026-12-29 快照）。
_FAST_TIMES = {
    "claude-opus-5-5": 2.0, "claude-opus-5": 2.0, "claude-opus-4-8": 2.0,
    "gpt-5-5": 2.5, "gpt-5-4": 2.0, "gpt-5-4-mini": 2.0, "gpt-5-3-codex": 2.0,
    "claude-fable-5-2": 2.0,
}

_FREE_RATES = {"input": 0.0, "output": 0.0, "cache_read": 0.0, "cache_write": 0.0}


def _build_index(table):
    qual, bare = {}, {}
    for key, rates in table.items():
        p, _, m = key.lower().partition("/")
        if not m:
            p, m = "", key
        ck = _canonical(p) + "/" + _canonical(m)
        if ck not in qual:
            qual[ck] = (key, rates)
        bare.setdefault(_canonical(m), []).append((p, m, rates))
    for lst in bare.values():
        lst.sort(key=lambda e: e[0])   # 同名多厂按 provider 字典序，保底确定性
    return {"qual": qual, "bare": bare}


def _index():
    global _IDX, _IDX_GEN, _GEN
    with _IDX_LOCK:
        if _IDX is None or _IDX_GEN != _GEN:
            _IDX = _build_index(current_table())
            _IDX_GEN = _GEN
        return _IDX


def _pick(lst, provider_id):
    """同名多厂选一（_PROVIDER_HINTS 同厂优先，否则字典序首个）→ (价, 原裸名)。"""
    if len(lst) == 1:
        e = lst[0]
    else:
        e = None
        for prov in _hint_providers(provider_id):
            for ent in lst:
                if ent[0] == prov:
                    e = ent
                    break
            if e is not None:
                break
        if e is None:
            e = lst[0]
    return e[2], e[1]


def lookup_full(model_id, provider_id=""):
    """模型名 → (四价, 命中键, 命中层级)。层级只取 exact/fuzzy/default（消费方
    词表，见匹配段注释），永不返回 None（未命中按 DEFAULT_RATES 兜底均价）。

    查询名与表键两侧先做 _canonical 拼写折叠（见匹配段注释）；claude-mythos-*
    按同版本 fable 计价（magpie mythosFable 同口径）；codex-auto-review/k3/k3-256k
    走 _ALIASES；:free 与腾讯 hy<版本>-free 免费档记 0（层级 exact，$0 即牌价）；
    -fast 在基础键精确命中时按 _FAST_TIMES 放大（层级 fuzzy，有效估算；r4 等
    自挂牌 -fast 键 exact 优先不受影响）。
    """
    idx = _index()
    raw = (model_id or "").strip().lower()
    if not raw:
        return dict(DEFAULT_RATES), "", "default"
    if raw.endswith(":free"):   # openrouter 的 :free 变体确按 $0 服务
        return dict(_FREE_RATES), raw, "exact"
    if _hy_free(raw):
        return dict(_FREE_RATES), raw, "exact"
    if "/" in raw:   # 模型名自带 provider 前缀：先按归一全限定精确匹配
        p, _, m = raw.partition("/")
        hit = idx["qual"].get(_canonical(p) + "/" + _canonical(m))
        if hit is not None:
            return dict(hit[1]), hit[0], "exact"
        raw = m
    b = _ALIASES.get(_canonical(raw), _canonical(raw))
    lst = idx["bare"].get(b)
    if lst:
        rates, key = _pick(lst, provider_id)
        return dict(rates), key, "exact"
    if b.startswith("claude-mythos-"):   # mythos 按同版本 fable（表无 mythos 键）
        lst = idx["bare"].get("claude-fable-" + b[len("claude-mythos-"):])
        if lst:
            rates, key = _pick(lst, provider_id)
            return dict(rates), key, "exact"
    if b.endswith("-fast"):
        core, mult = b[:-5], None
        if core.endswith("-build") and core.startswith("grok-") and any(c.isdigit() for c in core):
            core, mult = core[:-6], 2.0   # xAI 官方「Fast variant. 2x the price」
        if mult is None:
            mult = _FAST_TIMES.get(core)
        if mult:
            base = idx["bare"].get(core)
            if base:
                rates, base_key = _pick(base, provider_id)
                # 命中键回基础表键（tier=fuzzy 已标注估算属性，meta「按哪条牌价」可读）
                return {k: round(v * mult, 6) for k, v in rates.items()}, base_key, "fuzzy"
    fuzzy = [m for m in idx["bare"] if len(m) >= 5 and m in b]
    # 方向 B（查询名是键前缀）须词边界接续且查询名含版本数字，防 "gpt"/"kimi"
    # 这类短前缀随机挂到最长的含牌子串键（价差 2～8 倍）
    if len(b) >= 5 and any(c.isdigit() for c in b):
        fuzzy += [m for m in idx["bare"] if len(m) > len(b) and m.startswith(b) and m[len(b)] == "-"]
    if fuzzy:
        best = sorted(fuzzy, key=lambda m: (-len(m), m))[0]
        rates, key = _pick(idx["bare"][best], provider_id)
        return dict(rates), key, "fuzzy"
    return dict(DEFAULT_RATES), "", "default"


def lookup(model_id, provider_id=""):
    return lookup_full(model_id, provider_id)[0]


def compute_group_cost(model_id, provider_id, inp, out, cr, cw):
    """按本库口径计一组（同模型同 provider 聚合后）token 的美元费用。
    input 已含 cache_read/cache_creation，须先拆出裸输入；负数脏数据钳为 0。"""
    rates = lookup(model_id, provider_id)
    inp = max(0.0, float(inp or 0))
    out = max(0.0, float(out or 0))
    cr = max(0.0, float(cr or 0))
    cw = max(0.0, float(cw or 0))
    bare = max(0.0, inp - cr - cw)
    cost = (bare * rates["input"] + cr * rates["cache_read"]
            + cw * rates["cache_write"] + out * rates["output"]) / 1e6
    return round(cost, 8)


def merge_model_costs(groups):
    """groups: (model_id, provider_id, input, output, cache_read, cache_creation) 迭代。
    返回 (total_cost_usd, {首见原名 model_id: cost})；total 与分组各自 8 位小数。"""
    total = 0.0
    per = {}
    for model_id, provider_id, inp, out, cr, cw in groups:
        c = compute_group_cost(model_id, provider_id, inp, out, cr, cw)
        total += c
        if model_id:
            per[model_id] = round(per.get(model_id, 0.0) + c, 8)
    return round(total, 8), per


# ---- 峰谷时段（按数据源口径分窗口；纯时间判定，不依赖价表与联网）----
# DeepSeek 口径自 zcode-fox-widget pricing.mjs 移植；GLM Coding Plan 口径按官方
# 说明补充。当前无运行时消费者，先落基座：快照展示
# 与「按请求时刻选档计价/额度系数」都从这里取口径。

# 各数据源的高峰窗口（北京时间小时区间）：
#   deepseek = 工作日 9:00–12:00 与 14:00–18:00；周末全天谷自北京 2026-08-23
#              00:00 起（官方规则变更），分界前历史时刻周末仍按旧规则有峰，保留
#              分界让将来按时刻计价的历史桶不被新规则重算错。
#   glm-plan = 周一至周五 14:00–18:00（GLM Coding Plan 官方口径），周末自然非高峰。
PEAK_HOURS = {
    'deepseek': ((9, 12), (14, 18)),
    'glm-plan': ((14, 18),),
}
_WEEKEND_VALLEY_FROM_SEC = calendar.timegm((2026, 8, 22, 16, 0, 0))  # 北京 08-23 00:00

# 小时切换边界从 PEAK_HOURS 展开（每段起点与终点，外加 0 点跨日边界），不手写
# 第二份边界清单：改窗口只动 PEAK_HOURS 一处，切换点与判定不打架。
_PEAK_EDGES = {
    mode: tuple(sorted({0} | {h for start, end in hours for h in (start, end)}))
    for mode, hours in PEAK_HOURS.items()
}


# time.gmtime 能表示的范围（0001-01-01 ~ 9999-12-31）；超出它的 epoch 与 None / 非数同属非法输入
_EPOCH_MIN, _EPOCH_MAX = -62135596800, 253402300799


def _epoch_or_none(time_sec):
    """epoch 秒的合法性归一：None / 非数 / NaN / inf，以及超出 time.gmtime 表示范围的值，都返回 None。
    各峰谷函数对非法输入按谷处理、不抛错（time.gmtime 自己对越界值抛 OSError）。"""
    try:
        sec = int(time_sec)
    except (TypeError, ValueError, OverflowError):
        return None
    return sec if _EPOCH_MIN <= sec <= _EPOCH_MAX else None


def is_peak_time(time_sec, mode='deepseek'):
    """epoch 秒是否高峰时段（按北京时间判定，与机器时区无关）。

    mode 选数据源口径，窗口见 PEAK_HOURS；周末特例只有 deepseek 有（分界起全天
    谷），glm-plan 因「周一至五」定义周末自然非高峰。非法输入（None/非数/NaN/
    inf/超出可表示范围的 epoch）按谷 False 处理，不抛错；未知 mode 属调用方错误，
    让它照常 KeyError。
    """
    sec = _epoch_or_none(time_sec)
    if sec is None:
        return False
    try:
        bj = time.gmtime(sec + 8 * 3600)  # 加 8h 再按 UTC 读，即北京日历
    except (OSError, OverflowError, ValueError):
        return False   # 平台的 time_t 更窄时同样按非法输入处理
    # 周末恒为谷的条件：glm-plan 无分界、周一至五定义下周末恒非高峰；deepseek
    # 有 2026-08-23 生效分界（分界前周末按旧规则仍有峰，不豁免）
    if bj.tm_wday >= 5 and (mode != 'deepseek' or sec >= _WEEKEND_VALLEY_FROM_SEC):
        return False  # 5=周六 6=周日
    for start, end in PEAK_HOURS[mode]:
        if start <= bj.tm_hour < end:
            return True
    return False


def next_peak_change(time_sec, mode='deepseek'):
    """epoch 秒 → 下一个峰/谷切换点（epoch 秒），与 is_peak_time 同 mode 同口径。

    从北京当日 0 点起最多扫 12 天的小时边界，取第一个与当前状态相反的时刻；
    扫不到（理论不可达）兜底 +1 天，避免倒计时卡 00:00:00。非法输入返回 None。
    """
    sec = _epoch_or_none(time_sec)
    if sec is None:
        return None
    edges = _PEAK_EDGES[mode]
    cur = is_peak_time(sec, mode)
    day0 = (sec + 8 * 3600) // 86400 * 86400  # 北京当日 0 点（已含 8h 平移）
    for d in range(13):
        for edge in edges:
            cand = day0 + d * 86400 + edge * 3600 - 8 * 3600
            if cand <= sec:   # 只排除当前与过去时刻；边界前 1 秒（如 08:59:59）必须能取到 09:00:00
                continue
            if is_peak_time(cand, mode) != cur:
                return cand
    return sec + 86400


# GLM Coding Plan 峰谷额度消耗系数（官方说明）：系数乘在套餐额度扣减上，不是现金单价；
# 高峰窗口同 'glm-plan' 口径。
# 1) 历史套餐（V2 个人版 / 团队版，usage-revision）：
#    glm-5.3-flash 在 2026-11-24 ~ 2027-01-31（UTC+8）限时活动期间按原系数 50%（0.2/0.6）结算，
#    活动外按常规 0.4/1.2；glm-5.3-flashx 为体验版按常规 flash×2.5（1.0/3.0）。
# 2) V3 新版积分套餐（overview）：所有收录模型高峰期按基础积分 1.0 倍消耗，非高峰期按 0.5 倍消耗。
GLM_PLAN_PEAK_FACTOR = {
    'glm-5.4': (0.67, 2.0),
    'glm-5.3': (1.0, 3.0),
    'glm-5.3-flash': (0.4, 1.2),
    'glm-5.3-flashx': (1.0, 3.0),
}
GLM_PLAN_V3_PEAK_FACTOR = {k: (0.5, 1.0) for k in GLM_PLAN_PEAK_FACTOR}
_FLASH_PROMO_START = calendar.timegm((2026, 11, 24, 0, 0, 0)) - 8 * 3600   # 北京 2026-11-24 00:00:00
_FLASH_PROMO_END = calendar.timegm((2027, 2, 1, 0, 0, 0)) - 8 * 3600       # 北京 2027-02-01 00:00:00（含 1.31 全天；2026-12-25 官方宣布延期）
# 模型名匹配用精确等值（小写化后比较），不用子串——防 GLM-5.3-FlashX 子串误命中
# GLM-5.3-Flash；倍率徽标场景「未收录模型不显示」依赖这一语义


def _is_flash_promo(time_sec):
    sec = _epoch_or_none(time_sec)
    return sec is not None and _FLASH_PROMO_START <= sec < _FLASH_PROMO_END


def _glm_plan_pairs(time_sec, plan_version=None):
    ver = str(plan_version or '').strip().lower()
    promo = _is_flash_promo(time_sec)
    if ver == 'v3':
        if not promo:
            return GLM_PLAN_V3_PEAK_FACTOR
        pairs = dict(GLM_PLAN_V3_PEAK_FACTOR)
        pairs['glm-5.3-flash'] = (0.25, 0.5)
        return pairs
    if not promo:
        return GLM_PLAN_PEAK_FACTOR
    pairs = dict(GLM_PLAN_PEAK_FACTOR)
    pairs['glm-5.3-flash'] = (0.2, 0.6)
    return pairs


def glm_plan_peak_factor(model, time_sec, plan_version=None):
    """GLM Coding Plan 模型在指定时刻的额度消耗系数（float）。

    按 is_peak_time(…, 'glm-plan') 与 plan_version（v3/v2/v1/team）选 (非高峰, 高峰) 两档；
    模型名（去空白小写化）与系数表键精确等值匹配，未收录或名字为空按 1.0（无系数调整）。
    """
    ver = str(plan_version or '').strip().lower()
    pairs = _glm_plan_pairs(time_sec, plan_version=ver)
    pair = pairs.get(str(model or '').strip().lower())
    if not pair:
        return 1.0
    return pair[1] if is_peak_time(time_sec, 'glm-plan') else pair[0]


def peak_snapshot_segment(time_sec=None, version_override=None):
    """桌面快照 peak 段（消费契约见 model-peak-factor-badge.md（git 历史））。

    返回 {"glm_plan": {"is_peak": bool, "next_change_at": int,
    "factors": [[模型键, 非高峰, 高峰], …], "factors_v3": [[模型键, 非高峰, 高峰], …],
    "flash_promo": bool, "version_override": "v2"|"v3"|""}}；异常向上抛，由 zusage 侧
    _peak_segment_safe 宽捕获后省略字段。version_override 来自 config.json
    pricing.peak_plan_version（v545，用户钉套餐代际，选表语义见规格）：仅接受
    v2/v3（大小写不敏感），其余归一空串=自动。time_sec 缺省取当前时刻。
    """
    sec = int(time.time() if time_sec is None else time_sec)
    ov = str(version_override or '').strip().lower()
    v2_pairs = _glm_plan_pairs(sec, plan_version='v2')
    v3_pairs = _glm_plan_pairs(sec, plan_version='v3')
    return {"glm_plan": {
        "is_peak": is_peak_time(sec, 'glm-plan'),
        "next_change_at": next_peak_change(sec, 'glm-plan'),
        "factors": [[key, pair[0], pair[1]] for key, pair in v2_pairs.items()],
        "factors_v3": [[key, pair[0], pair[1]] for key, pair in v3_pairs.items()],
        "flash_promo": _is_flash_promo(sec),
        "version_override": ov if ov in ('v2', 'v3') else '',
    }}


# ---- 运行时覆盖层与汇率（pricing-cache.json）----
_STATE_LOCK = threading.Lock()
_START_LOCK = threading.Lock()
_STARTED = False     # 刷新线程已启动（幂等；与 _WAKE 分开——_WAKE 置位会让 wait 立即返回）
_OVERLAY = None      # 覆盖表（cache 文件 pricing 段）
_MERGED = None       # builtin+overlay 合并表（代际缓存）
_FX = None           # {"rate","at","source"}
_CACHE_PATH = None   # Path
_CACHE_ST = None     # 已加载的 (st_mtime_ns, st_size)
_CFG = {"url": PRICING_URL, "fx_url": FX_URL, "fetch": True}
_WAKE = threading.Event()


def configure(cfg=None, config_dir=None):
    """注入 pricing 配置与缓存目录。缓存文件落 config.json 同目录（运行目录即
    config 所在目录）；config_dir 为 None 时按脚本目录 → 标准数据目录双基地查找。"""
    global _CACHE_PATH
    p = (cfg or {}).get("pricing")
    if not isinstance(p, dict):
        p = {}
    fx = p.get("fx") if isinstance(p.get("fx"), dict) else {}
    base = Path(config_dir) if config_dir else Path(__file__).parent
    if config_dir is None:
        alt = Path.home() / ".zcode" / "zcode-token-usage-statusbar"
        if not (base / "config.json").exists() and (alt / "config.json").exists():
            base = alt
    with _STATE_LOCK:
        _CFG["url"] = p.get("url") or PRICING_URL
        _CFG["fx_url"] = fx.get("url") or FX_URL
        _CFG["fetch"] = p.get("fetch") is not False
        _CACHE_PATH = base / "pricing-cache.json"


def _valid_rates_map(mapping):
    if not isinstance(mapping, dict):
        return False
    for v in mapping.values():
        if not isinstance(v, dict) or not isinstance(v.get("input"), (int, float)) \
                or not isinstance(v.get("output"), (int, float)):
            return False
        for k in ("input", "output", "cache_read", "cache_write"):
            x = v.get(k)
            if x is not None and (not isinstance(x, (int, float)) or not math.isfinite(x) or x < 0):
                return False
    return True


def _valid_fx(fx):
    if not isinstance(fx, dict):
        return False
    r = fx.get("rate")
    return isinstance(r, (int, float)) and math.isfinite(r) and 0 < r < 1e6


def _bump_gen():
    global _MERGED, _GEN
    _MERGED = None
    _GEN += 1


def _lazy_reload():
    """快照路径的低开销入口：stat 缓存文件，变了才重读（含外部手工放置的缓存）。"""
    global _CACHE_ST, _OVERLAY, _FX
    if _CACHE_PATH is None:
        return
    try:
        st = os.stat(_CACHE_PATH)
        sig = (st.st_mtime_ns, st.st_size)
    except OSError:
        return
    if sig == _CACHE_ST:
        return
    data = {}
    try:
        data = json.loads(_CACHE_PATH.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or data.get("version") != CACHE_VERSION:
            data = {}
    except (OSError, ValueError):
        data = {}
    overlay = data.get("pricing")
    fx = data.get("fx")
    with _STATE_LOCK:
        if _valid_rates_map(overlay):
            _OVERLAY = overlay
        else:
            _OVERLAY = None
        _FX = fx if _valid_fx(fx) else None
        _CACHE_ST = sig   # 损坏文件同样记位，避免每个快照反复解析
        _bump_gen()


def current_table():
    global _MERGED
    _lazy_reload()
    with _STATE_LOCK:
        if _MERGED is None:
            m = dict(PRICING)
            if _OVERLAY:
                m.update(_OVERLAY)
            _MERGED = m   # 覆盖层变化经 _bump_gen 置空后由本处重建
        return _MERGED


def fx_view():
    """当前汇率视图（供快照顶层 fx 字段）：{"rate","at","source"} 或 None。"""
    _lazy_reload()
    with _STATE_LOCK:
        return dict(_FX) if _FX else None


def _read_cache_raw():
    if _CACHE_PATH is None:
        return {}
    try:
        d = json.loads(_CACHE_PATH.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _replace_with_retry(tmp, path):
    """os.replace 短暂重试。Windows 上目标被任何句柄打开时替换都被拒绝——pricing-cache.json 的读者
    是并发的 serve / MCP / 逐问脚本（各自启动时读一次），都是微秒级短开，重试窗口远大于它；静默
    放弃会让这一轮刷新作废、下一次要等 12 小时。永久性拒绝只是多等约 190ms 才上抛同一异常。"""
    for attempt in range(20):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            if attempt == 19:
                raise
            time.sleep(0.01)


def _write_cache(payload):
    """校验 → 同目录临时文件 → os.replace 原子替换 → 重载内存。"""
    if _CACHE_PATH is None:
        return
    if payload.get("pricing") is not None and not _valid_rates_map(payload["pricing"]):
        return
    if payload.get("fx") is not None and not _valid_fx(payload["fx"]):
        payload = dict(payload)
        payload["fx"] = None
        payload["fx_at"] = None
    tmp = _CACHE_PATH.with_name(_CACHE_PATH.name + ".tmp")
    try:
        tmp.write_text(json.dumps(payload, ensure_ascii=False, sort_keys=True), encoding="utf-8")
        _replace_with_retry(tmp, _CACHE_PATH)
    except OSError:
        try:
            tmp.unlink()
        except OSError:
            pass
        return
    global _CACHE_ST
    with _STATE_LOCK:
        _CACHE_ST = None
    _lazy_reload()


def _fetch_json(url):
    # 惰性导入：只有真正联网拉价表/汇率时才需要 urllib.request（它会带起 http.client / email / ssl，
    # 冷启动实测多约 20ms）；一次性 CLI、hook 路径与绝大多数 serve 请求从不走到这里。
    import urllib.request
    req = urllib.request.Request(url, headers={"User-Agent": "zcode-token-usage-statusbar-pricing/1"})
    with urllib.request.urlopen(req, timeout=FETCH_TIMEOUT_S) as resp:
        if resp.status != 200:
            raise OSError("http %s" % resp.status)
        return json.loads(resp.read().decode("utf-8", "replace"))


def _fetch_fx(url):
    """汇率源返回 {rates:{CNY:number}}（open.er-api / frankfurter 同形）。
    拉不到或形状不对返回 None——展示层诚实降级 USD，不编造汇率。"""
    try:
        d = _fetch_json(url)
        rate = (d.get("rates") or {}).get("CNY") if isinstance(d, dict) else None
        if isinstance(rate, (int, float)) and math.isfinite(rate) and 0 < rate < 1e6:
            return round(float(rate), 6)
    except Exception:
        pass
    return None


def _host(url):
    m = re.match(r"https?://([^/]+)", url or "")
    return m.group(1) if m else url or ""


def _refresh_once():
    """按 12h TTL 各自查新：价表(models.dev)与汇率(er-api)。任一成功即合并落盘；
    失败的部分保留磁盘旧值。"""
    now_ms = int(time.time() * 1000)
    cache = _read_cache_raw()
    overlay = None
    fx = None
    if now_ms - (cache.get("pricing_at") or 0) >= PRICING_TTL_MS:
        try:
            data = _fetch_json(_CFG["url"])
            overlay = convert_models_dev(data) or None   # 空结果视同失败，保留旧值
        except Exception:
            overlay = None
    if now_ms - (cache.get("fx_at") or 0) >= PRICING_TTL_MS:
        fx_urls = [_CFG["fx_url"]]
        if _CFG["fx_url"] == FX_URL:   # 仅默认主源时走公益兜底链（自定义配置不擅自换源）
            if FX_FALLBACK_URL not in fx_urls:
                fx_urls.append(FX_FALLBACK_URL)
        for fx_url in fx_urls:
            rate = _fetch_fx(fx_url)
            if rate:
                fx = {"rate": rate, "at": now_ms, "source": _host(fx_url)}
                break
    if overlay is None and fx is None:
        return
    _write_cache({
        "version": CACHE_VERSION,
        "pricing": overlay if overlay is not None else cache.get("pricing"),
        "pricing_at": now_ms if overlay is not None else cache.get("pricing_at"),
        "fx": fx if fx is not None else cache.get("fx"),
        "fx_at": now_ms if fx is not None else cache.get("fx_at"),
    })


def _refresh_loop():
    """daemon 线程：启动即按 TTL 查新一次，此后每 12h 一 tick（价表+汇率同 tick）。
    随 serve 进程退出终止，无独立清理面。"""
    while True:
        try:
            _refresh_once()
        except Exception:
            pass
        _WAKE.wait(SYNC_INTERVAL_S)


def start_refresh(cfg=None, config_dir=None):
    """serve 常驻进程启动时调用一次；一次性 CLI 不调用（只读不拉网）。
    cfg 传 None 且已 configure 过时不覆盖既有配置。返回线程对象或 None（fetch 关闭/已启动）。"""
    global _STARTED
    if cfg is not None or _CACHE_PATH is None:
        configure(cfg, config_dir)
    if not _CFG["fetch"]:
        return None
    with _START_LOCK:
        if _STARTED:
            return None
        _STARTED = True
    t = threading.Thread(target=_refresh_loop, name="token-pricing-sync", daemon=True)
    t.start()
    return t
