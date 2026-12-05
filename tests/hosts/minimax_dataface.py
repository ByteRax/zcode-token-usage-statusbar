# -*- coding: utf-8 -*-
"""MiniMax Code（mcode）本地 runtime SQLite 数据面 synthetic 投影（纯函数，未接入生产）。

RaxBox Foundation P08 预研交付（N02/N03/N04）：把 MiniMax Code 官方客户端
``<dataDir>/v2/sqlite/runtime-state.sqlite`` 的 ``local_runtime_token_usage``
行投影为与本插件 ``model_usage`` 消费面同构的行，用于**契约证明**，不是产品
适配——产品侧 ``HOSTS`` 注册未发生，真实接入须先在实机 0.8.x DB 上逐列复核
（开源 repo 落后 npm 约 2 个 minor，schema 以实机为准；见外部台账
evidence/P08/minimax-code-research.md 与 raxbox-foundation.md（git 历史） 预研节）。

表形态依据（2026-12-05 调查快照，源 ``packages/local-runtime-v2/.../schema/usage.ts``）：
- 列：``id``(rowid 水位)/``session_id``/``agent_name``/``framework_type``/
  ``turn_id``/``model``/``ts``(epoch ms)/``input_tokens``/``output_tokens``/
  ``reasoning_tokens``/``cache_read_tokens``/``cache_write_tokens``/
  ``cost_usd``/``raw``；写入语义＝带 provider usage 的 assistant 消息在
  canonical history commit 之后 best-effort 追加一行（按请求完成入库）。
- 官方迁移纪律为 additive/frozen SQL contract；本投影按**列名探测**取值，
  缺列按不可用降级，不因增列失败（schema 漂移容忍）。

口径差异（相对本插件 ZCode 口径，展示层换算在此显式完成）：
- MiniMax ``input_tokens`` **不含** ``cache_read_tokens``；本插件「input 已含
  cache_read」→ 投影行 ``input_tokens``＝两列之和，另保留原始值于
  ``source_input_tokens`` 供审计。
- ``reasoning_tokens`` 与 ``output_tokens`` 可能重叠（官方 SDK README 明示）；
  本插件「output 已含思考」→ 投影行直接沿用 ``output_tokens``，不叠加。
- 无 TTFT/first-token 字段 → ``first_token_at`` 恒 None，逐字速度口径在本
  宿主**不可用**（绝不用 ts 间距伪造）。

降级纪律（对齐仓库「取不到的指标按不可用降级、不返回 0 假值」）：
- NULL 值列 → 投影行该键为 None；
- 核心列缺失（schema 漂移超出容忍）→ :func:`detect_minimax_usage_schema`
  返回结构化 blocker，投影函数拒绝不认识的面。
"""

import json

# 调查快照的 usage 表核心列（缺任一即 blocker——这些列缺失意味着连最基础的
# 用量行都无法可信投影；additive 增列不影响）。
MINIMAX_USAGE_REQUIRED_COLUMNS = frozenset({
    "id", "session_id", "agent_name", "ts",
    "input_tokens", "output_tokens",
    "cache_read_tokens", "cache_write_tokens",
})

# 可选列：缺失时对应投影键为 None（调查快照中 ``turn_id``/``model``/
# ``cost_usd`` 登记 NULL；``reasoning_tokens`` 的可空性台账与防御形态取
# 中性——按 NULL 容忍处理，实机复核后收敛）。
MINIMAX_USAGE_OPTIONAL_COLUMNS = frozenset({
    "turn_id", "model", "reasoning_tokens", "cost_usd",
})

# 调查快照中存在、本投影**有意不消费**的列（``model_usage`` 消费面无对应
# 物）：与未知的未来增列区分开，避免 detect 把「已知未投影」误报为
# additive 漂移。
MINIMAX_USAGE_KNOWN_UNPROJECTED = frozenset({"framework_type", "raw"})

# 投影行键：与 tests/hosts/dsh_dataface.py 的 PROJECTION_KEYS 语义对齐（两
# 模块各自登记、由 tests/test_future_host_dataface.py 断言键集一致，模块间
# 不互 import——tests/hosts/ 成员经 spec loader 独立加载）。
PROJECTION_KEYS = (
    "session_id",
    "model",
    "provider_id",
    "input_tokens",
    "source_input_tokens",
    "output_tokens",
    "cache_read_tokens",
    "cache_write_tokens",
    "reasoning_tokens",
    "cost_usd",
    "started_at",
    "completed_at",
    "first_token_at",
    "turn_id",
    "agent_name",
    "rowid",
)


def detect_minimax_usage_schema(columns):
    """按列名集合探测 usage 表面，返回 (ok, info)。

    ``columns`` 为表的实际列名集合/序列。additive 增列放行；核心列缺失返回
    blocker（schema 漂移超出容忍，绝不猜测投影）。
    """
    cols = set(columns)
    missing = sorted(MINIMAX_USAGE_REQUIRED_COLUMNS - cols)
    if missing:
        return False, {
            "blocker": "usage table missing required columns",
            "missing": missing,
        }
    return True, {
        "optional_missing": sorted(MINIMAX_USAGE_OPTIONAL_COLUMNS - cols),
        "known_unprojected": sorted(cols & MINIMAX_USAGE_KNOWN_UNPROJECTED),
        "additive_columns": sorted(cols - MINIMAX_USAGE_REQUIRED_COLUMNS
                                   - MINIMAX_USAGE_OPTIONAL_COLUMNS
                                   - MINIMAX_USAGE_KNOWN_UNPROJECTED),
    }


def project_minimax_usage_row(row):
    """单行 ``local_runtime_token_usage`` → 投影 dict。

    ``row`` 为 mapping（sqlite3.Row / dict 皆可）。口径换算见模块 docstring；
    ``input_tokens``＝input+cache_read（本插件口径），原始值存
    ``source_input_tokens``。NULL 保持 None，不造 0。
    """
    def val(name):
        try:
            return row[name]
        except (KeyError, IndexError):
            return None

    input_tokens = val("input_tokens")
    cache_read = val("cache_read_tokens")
    if input_tokens is None:
        merged_input = None
    elif cache_read is None:
        merged_input = input_tokens
    else:
        merged_input = input_tokens + cache_read

    return {
        "session_id": val("session_id"),
        "model": val("model"),
        "provider_id": None,
        "input_tokens": merged_input,
        "source_input_tokens": input_tokens,
        "output_tokens": val("output_tokens"),
        "cache_read_tokens": cache_read,
        "cache_write_tokens": val("cache_write_tokens"),
        "reasoning_tokens": val("reasoning_tokens"),
        "cost_usd": val("cost_usd"),
        # 单一时刻投影：宿主行只有一个 ts——started/completed 同值，生成
        # 窗口不可从该行推导（0 ms 差值是投影语义，不是真实耗时）。
        "started_at": val("ts"),
        "completed_at": val("ts"),
        "first_token_at": None,
        "turn_id": val("turn_id"),
        "agent_name": val("agent_name"),
        "rowid": val("id"),
    }


def parse_minimax_cost_raw(raw_text):
    """解析 usage 行 ``raw`` 列（原始 provider usage JSON 文本）。

    宿主把原始 usage 存 TEXT 列；损坏/非对象时返回 None（降级，不抛异常），
    供契约测试验证「raw 不影响主投影」。
    """
    if not raw_text:
        return None
    try:
        parsed = json.loads(raw_text)
    except ValueError:
        return None
    return parsed if isinstance(parsed, dict) else None
