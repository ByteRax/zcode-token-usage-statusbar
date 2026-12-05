# -*- coding: utf-8 -*-
"""DeepSeek Harness（dsh）会话数据面 synthetic 解析器（纯函数，未接入生产）。

RaxBox Foundation P08 预研交付（N03/N04）：把 dsh 会话 JSONL 事件流投影为与
本插件 ``model_usage`` 消费面同构的行，用于**契约证明**，不是产品适配——
产品侧 ``HOSTS`` 注册未发生（真实接入须先取得可核实证据，见
raxbox-foundation.md（git 历史） 预研节与外部台账 evidence/P08/）。

字段形态依据（2026-12-05 调查快照，外部台账 deepseek-harness-research.md）：
- 公开版本化 schema ``docs/persistence-schema.json``（SESSION_FORMAT_VERSION V4，
  ``docs/session-format-status.md``）：envelope 带 ``type``/``time``(Unix ms)/
  ``seq``/``turn``/``step``；``TokenUsage`` 含 ``inputTokens``/``outputTokens``
  必填与 ``cacheReadTokens``/``cacheWriteTokens``/``reasoningTokens`` 可选。
- 实机探查（本机 desktop 0.2.x，外部台账 dsh-live-probe.md）：会话文件为
  ``session.v4.jsonl.zstd``（zstd 压缩）——**与「Uncompressed JSONL」文档不符**，
  构成接入 blocker（Python 3.8 标准库无 zstd 解压）。usage 为 optional 字段，
  本机样本未含任何 usage/assistant 记录，**usage 提取链未在真实会话上验证**。
- ``assistant/message`` 本身不带 model/provider；逐请求归属需 ``model/selection``
  事件 latest-wins 关联（实机已见该事件类型，字段名按调查快照，未逐字验证）。
- **口径未定项**：dsh 文档未明示 ``inputTokens``/``outputTokens`` 是否已含
  cache——本投影原样透传（不做 MiniMax 式合并）；接入前实机实测口径后，
  若与 MiniMax 同为「input 不含 cache」，须引入与 :mod:`minimax_dataface`
  对称的换算与 ``source_input_tokens`` 审计键。

降级纪律（对齐仓库「取不到的指标按不可用降级、不返回 0 假值」）：
- 事件缺 usage → 不产出行（绝不造 0）；
- 归属缺失 → 行的 ``model``/``provider_id`` 为 None；
- 未知事件类型 → 跳过；
- zstd 压缩面 → :func:`detect_dsh_session_file` 给出结构化 blocker 标记，
  不尝试解压。
"""

import json

ZSTD_MAGIC = b"\x28\xb5\x2f\xfd"

# 实机探查与公开 schema 一致的事件命名（斜杠分层）；synthetic 夹具只允许
# 使用这里登记过的名字或显式的 "synthetic/" 前缀，防止夹具漂移出证据面。
KNOWN_DSH_EVENT_TYPES = frozenset({
    "session",
    "assistant/message",
    "usage",
    "model/selection",
    "tool/call",
    "tool/result",
    "compaction/summary",
    "permission/preset",
    "sandbox/mode",
    "approval/policy",
})

# 投影行键：与本插件 model_usage 消费面对齐（名字对齐 ZCode 库列名的
# snake_case 形态；时间保持 envelope 的 Unix 毫秒原值，时区换算归消费端）。
PROJECTION_KEYS = (
    "model",
    "provider_id",
    "input_tokens",
    "output_tokens",
    "cache_read_tokens",
    "cache_write_tokens",
    "reasoning_tokens",
    "started_at",
    "completed_at",
    "turn_id",
    "seq",
)


def detect_dsh_session_file(header):
    """识别 dsh 会话文件头，返回 (ok, info)。

    ``header`` 支持两种形态：文件首行原始字节（bytes——先按 zstd magic 嗅探，
    未命中再按 JSON 对象解析）；或已解析的 dict（zstd 解压前的调用方只传
    {"zstd": True} 形态的占位）。返回的 info 携带结构化 blocker/版本信息，
    绝不抛异常。
    """
    if isinstance(header, (bytes, bytearray)):
        if bytes(header[:4]) == ZSTD_MAGIC:
            return False, {
                "blocker": "session payload is zstd-compressed; "
                           "python 3.8 stdlib has no zstd reader (3.14+ only)",
            }
        try:
            header = json.loads(bytes(header).decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return False, {"blocker": "session header not valid utf-8 json"}
    if not isinstance(header, dict):
        return False, {"blocker": "session header not a json object"}
    if header.get("zstd"):
        return False, {
            "blocker": "session payload is zstd-compressed; "
                       "python 3.8 stdlib has no zstd reader (3.14+ only)",
            "format": header.get("format"),
        }
    version = header.get("version")
    if not version:
        return False, {"blocker": "session header missing version"}
    return True, {"version": version}


def _token_usage_fields(usage):
    """TokenUsage dict → 投影 token 字段；缺键保持 None，不造 0。"""
    if not isinstance(usage, dict):
        return {}
    out = {}
    for src, dst in (
        ("inputTokens", "input_tokens"),
        ("outputTokens", "output_tokens"),
        ("cacheReadTokens", "cache_read_tokens"),
        ("cacheWriteTokens", "cache_write_tokens"),
        ("reasoningTokens", "reasoning_tokens"),
    ):
        if src in usage:
            out[dst] = usage[src]
    return out


def parse_dsh_session_events(lines):
    """解析 dsh 会话 JSONL 行序列，返回 (rows, meta)。

    ``lines`` 为已解压的 JSON 行文本列表（调用方负责解压；本模块不碰压缩面）。
    ``rows`` 为按 ``seq`` 升序的投影行（键见 :data:`PROJECTION_KEYS`）；
    ``meta`` 携带 version、事件计数与跳过统计，供契约测试与降级审计。
    """
    model_state = {"model": None, "provider_id": None}
    version = None
    rows = []
    counts = {"known": 0, "unknown": 0, "skipped_no_usage": 0, "unparsable": 0}
    for line in lines:
        if not line or not line.strip():
            continue
        try:
            ev = json.loads(line)
        except ValueError:
            counts["unparsable"] += 1
            continue
        if not isinstance(ev, dict):
            counts["unparsable"] += 1
            continue
        etype = ev.get("type")
        if etype == "session":
            version = ev.get("version", version)
            counts["known"] += 1
            continue
        if etype == "model/selection":
            # latest-wins 归属（调查快照字段名；未逐字验证，schema 漂移时
            # 归属退化为 None，不误绑）。
            if "model" in ev:
                model_state["model"] = ev.get("model")
            if "provider" in ev:
                model_state["provider_id"] = ev.get("provider")
            counts["known"] += 1
            continue
        usage = None
        if etype == "assistant/message":
            msg = ev.get("message")
            usage = msg.get("usage") if isinstance(msg, dict) else None
        elif etype == "usage":
            usage = ev.get("usage")
        # usage 缺席或形态损坏（非 dict）一律按「无 usage」跳过：不产行、
        # 不造 0、不抛——与降级纪律一致。
        if not isinstance(usage, dict):
            if etype in KNOWN_DSH_EVENT_TYPES:
                counts["known"] += 1
            else:
                counts["unknown"] += 1
            counts["skipped_no_usage"] += 1
            continue
        row = {key: None for key in PROJECTION_KEYS}
        row.update(_token_usage_fields(usage))
        row["model"] = model_state["model"]
        row["provider_id"] = model_state["provider_id"]
        # 单一时刻投影：envelope 只有一个 time，started/completed 同值——
        # 生成窗口不可从该行推导（0 ms 差值是投影语义，不是真实耗时）。
        row["started_at"] = ev.get("time")
        row["completed_at"] = ev.get("time")
        row["turn_id"] = ev.get("turn")
        row["seq"] = ev.get("seq")
        rows.append(row)
        counts["known"] += 1
    # seq 升序；None seq 落尾且互不比较（兜 None & None 的 TypeError）
    rows.sort(key=lambda r: (r["seq"] is None,
                             r["seq"] if r["seq"] is not None else 0))
    meta = {"version": version, "rows": len(rows)}
    meta.update(counts)
    return rows, meta
