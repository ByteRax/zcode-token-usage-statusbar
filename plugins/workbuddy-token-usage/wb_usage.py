# -*- coding: utf-8 -*-
"""WorkBuddy 会话用量解析（只读，标准库）。

数据源：`~/.workbuddy/projects/<项目>/<sessionId>.jsonl` 的会话正文。
每次模型调用在 `providerData` 里带了完整的 `rawUsage`（prompt/completion/思考/缓存/credit）
与 `conversationRequestId` + `stepSeq`，所以 WorkBuddy 并非只有会话级数据：

    providerData.rawUsage = {
      prompt_tokens, completion_tokens, total_tokens,
      completion_tokens_details.reasoning_tokens,
      prompt_tokens_details.cached_tokens,
      prompt_cache_hit_tokens / prompt_cache_miss_tokens,
      cache_read_input_tokens, cache_creation_input_tokens, prompt_cache_write_tokens,
      credit
    }

口径（与 ZCode 侧对齐，能对齐的对齐、对不齐的写清楚）：
- 一次「请求」= 一次模型调用（request × step）；同一 (request, step) 可能在 reasoning 与
  function_call 两条记录里重复出现，按 request+step 去重。
- 轮（turn）= 用户消息条数（`type=message, role=user`）。
- 生成耗时：模型响应的 timestamp − 触发它的上一条记录（用户消息或工具结果）的 timestamp，
  即「模型开始出字 → 出完」，工具执行时间不含在内；含思考与网络往返，所以速度是近似值。
  窗口 < 200ms 视为无有效样本（与 ZCode `MIN_GEN_MS` 同口径）。
- 工具调用 = `function_call` 记录数；错误 = `function_call_result` 里非 completed 的条数。
- 费用：按模型分组走 token_pricing 的牌价（MODEL_ALIASES 处理 v4.1 这类命名差异）；价表查不到就不算，返回 None 并在 cost_unknown 里点名，绝不按兜底均价冒充。
- code 变更：WorkBuddy 没有逐会话增删行统计，返回 None（展示层按不可用处理）。

缓存：解析结果按 (path, mtime_ns, size, ino, dev) 记住（LRU 有界，条目数与粗粒度
体积双上限）；目录清单带子目录 mtime 哨兵跨帧复用。文件不变就不重复解析。
"""
import json
import os
import time
from collections import OrderedDict
from pathlib import Path

MIN_GEN_MS = 200
MAX_GEN_MS = 3_600_000
_SESSION_TIMEOUT_MS = 30 * 60 * 1000

# 解析缓存（LRU 有界）：键含 (path, mtime_ns, size, ino, dev)，文件不变就不重复解析。
# 之前「超 512 条整表清空」在 600 文件的真机项目上每帧自清、下一帧全部重解析（1.2s/帧）；
# 改为 LRU 淘汰后热帧零读盘。条目数与粗粒度体积（请求/事件条数和）双上限兜内存。
# 上限依据：完整解析只需覆盖「今日窗口内改过的 ∪ 当前 cwd 的」文件（真机 600 文件项目
# 全命中也够，×3 余量）；超出的部分由 _SUMMARY 先筛（cwd 不匹配的不进这里），最坏退化为
# 「窗口内文件重解析」，不是全量。
_CACHE = OrderedDict()
_CACHE_MAX = 2048
_CACHE_WEIGHT_MAX = 200_000
_CACHE_WEIGHT = 0

# 轻量摘要缓存（与完整解析缓存分离）：键同款文件身份键，值只存归一化后的 cwd。
# aggregate_cwd 先查它：cwd 不匹配的文件直接跳过——不碰完整缓存、不读盘。没有这一层，
# 文件数超过完整缓存上限时逐帧顺序扫描是 LRU 最坏访问模式（命中率归零、退回全量重解析）。
# 值约定：""=解析过但没有 cwd 或解析失败；None（get 缺席）=查无摘要、需要解析。
# 每条约 0.3KB（路径串 + 4 个整数 + 短串 + 槽位），1 万条 ≈ 3MB 封顶。
_SUMMARY = OrderedDict()
_SUMMARY_MAX = 10_000

# 目录清单缓存：projects 根 → 子目录哨兵 + 文件清单。文件增删/改名必然改动所在目录
# 的 mtime，哨兵失配即重建；文件内容修改不在这里判断——由解析键的逐文件 stat 兜住。
_LISTING = {}
_LISTING_MAX_AGE_MS = 5000


def cache_clear():
    """清空解析缓存与目录清单（测试与排查用）：条目与体积计数一起重置。"""
    global _CACHE_WEIGHT
    _CACHE.clear()
    _CACHE_WEIGHT = 0
    _LISTING.clear()
    _SUMMARY.clear()

# 价表是可选增强：旧构建/精简包里没有 token_pricing.py 时，费用整体降级为「不可得」，
# 其余指标照常，不因缺价表把整帧拖垮。
try:
    import token_pricing as _pricing
except ImportError:   # pragma: no cover - 仅在精简部署里发生
    _pricing = None

# WorkBuddy 的模型 id 与价表条目名不总一致：**逐条显式映射**，不做通用模糊替换——
# 错配一个牌价（把 pro 按 flash 计价）比老实写「不可得」更糟。新增别名时把依据写在右边。
MODEL_ALIASES = {
    # 价表里唯一带 v4.1 的条目（models.dev 的 mistral 渠道，2026-10-17 版）；
    # 官方 family 只到 v4，直接按 v4 计价会低估
    "deepseek-v4.1-flash": "deepseek-v4-1-flash-1017",
}


def price_alias(model_id):
    """WorkBuddy 模型 id → 价表查询名；无别名时原样返回（归一为小写）。"""
    name = str(model_id or "").strip().lower()
    return MODEL_ALIASES.get(name, name)


def model_cost(model_id, inp, out, cache_read, cache_write):
    """单模型费用（美元）。返回 (usd|None, meta)。

    None = 该模型在价表里查不到（lookup 落到 default 兜底）= 费用**不可得**，
    调用方必须如实标注，不能拿 DEFAULT_RATES 的 $1/$5 冒充真实牌价。
    meta 带命中键与四价，供报表和浮层说明「按哪条牌价算的」。
    """
    name = str(model_id or "")
    blank = {"model": name, "priced": False}
    if _pricing is None:
        return None, dict(blank, reason="no-pricing")
    key = price_alias(name)
    try:
        rates, hit, level = _pricing.lookup_full(key)
        if level == "default":
            return None, dict(blank, reason="not-in-table")
        usd = _pricing.compute_group_cost(key, "", inp, out, cache_read, cache_write)
    except Exception:   # noqa: BLE001 — 计价失败不影响其它指标
        return None, dict(blank, reason="calc-failed")
    return usd, {
        "model": name, "priced": True, "usd": usd, "key": hit, "level": level,
        "rates": {k: round(float(rates[k]), 6)
                  for k in ("input", "output", "cache_read", "cache_write")},
    }


def cost_of_requests(reqs):
    """一组请求 → (总额|None, 模型明细列表, 未定价模型名列表)。

    按模型分组后各自计价：**只把价表命中的模型计入总额**，未命中的进
    `cost_unknown`，上层据此显示「部分预估」而不是假装全额。
    """
    groups = {}
    for r in reqs:
        g = groups.setdefault(r.get("model") or "", {"input": 0, "output": 0,
                                                    "cache_read": 0, "cache_write": 0,
                                                    "requests": 0})
        g["requests"] += 1
        g["input"] += r.get("prompt", 0)
        g["output"] += r.get("output", 0)
        g["cache_read"] += r.get("cache_read", 0)
        g["cache_write"] += r.get("cache_write", 0)
    total, priced, models, unknown = 0.0, 0, [], []
    for name, g in groups.items():
        usd, meta = model_cost(name, g["input"], g["output"], g["cache_read"], g["cache_write"])
        meta.update({"input": g["input"], "output": g["output"], "requests": g["requests"]})
        if usd is None:
            unknown.append(name or "?")
        else:
            total += usd
            priced += 1
        models.append(meta)
    models.sort(key=lambda m: -m["input"])
    return (round(total, 8) if priced else None), models, unknown


def projects_root(home=None):
    base = Path(home) if home else Path(os.environ.get("WORKBUDDY_HOME") or (Path.home() / ".workbuddy"))
    return base / "projects"


def _dir_sentinel(root):
    """root 下各项目目录的 (ino, dev, mtime_ns, size, jsonl_n)。

    「文件增删/改名必然改动所在目录的 mtime」只在 POSIX 成立：2026-11-30 Windows 11
    实测 NTFS 的目录 mtime 懒更新——新建/删除文件后 stat 观察不到变化，仅靠目录
    mtime 的哨兵会把新增 .jsonl 掩盖到 5s 兜底。故在元组尾数另计各目录内的 .jsonl
    条目数（同帧 scandir 直读 dirent，不逐文件 stat）：增删/跨目录移动 .jsonl 必然
    改变计数，同目录原地改名计数不变、与覆写同界靠 5s 兜底；原地覆写不变由解析键
    的逐文件 stat 兜住。子目录读不动保留 -1：连续读不动的两帧相等不重建（glob 同样
    进不去），可读后计数变化必失配自愈。计数按小写后缀比对，与 Windows 大小写不
    敏感的 glob 口径对齐。"""
    out = {}
    try:
        with os.scandir(root) as it:
            for entry in it:
                try:
                    if entry.is_dir():
                        st = entry.stat()
                        n = -1
                        try:
                            with os.scandir(entry.path) as sit:
                                n = 0
                                for se in sit:
                                    if se.name.lower().endswith(".jsonl") and se.is_file():
                                        n += 1
                        except OSError:
                            pass   # 读不动保留 -1：与上一帧比较必失配，触发重建
                        out[entry.name] = (st.st_ino, st.st_dev, st.st_mtime_ns, st.st_size, n)
                except OSError:
                    continue   # 单个目录探测失败不拖垮整帧，交给 glob 重建兜底
    except OSError:
        return None
    return out


def _transcripts(home=None):
    """目录清单（哨兵缓存复用）+ 逐文件新鲜 stat → [(path, stat_result)]。

    清单（路径集合）可以跨帧共享；元数据每次现取——排序「新到旧」与今日窗口过滤
    都必须用新鲜 stat，语义与「每调用全量重扫」逐字段一致（刚被改写的文件不会拿旧
    mtime 去比窗口）。"""
    root = projects_root(home)
    key = str(root)
    files = None
    memo = _LISTING.get(key)
    # 兜底年龄走单调时钟：墙钟回拨会让「now − at」为负、清单被当成永久新鲜
    if memo is not None and time.monotonic() * 1000.0 - memo["at"] <= _LISTING_MAX_AGE_MS:
        if _dir_sentinel(root) == memo["sentinel"]:
            files = memo["files"]
    if files is None:
        if not root.is_dir():
            _LISTING.pop(key, None)
            return []
        # 先取哨兵再扫描、扫完复核一次：glob 期间新建的文件若被「旧清单 + 新哨兵」
        # 组合掩盖，会缺席到 5s 兜底。两次仍不一致就只本帧用现扫结果、不落缓存，
        # 下一帧全量重建（自愈收敛）。
        scan = None
        for attempt in (0, 1):
            before = _dir_sentinel(root)
            try:
                scan = [p for p in root.glob("*/*.jsonl") if p.is_file()]
            except OSError:
                return []
            after = _dir_sentinel(root)
            if before is not None and before == after:
                _LISTING[key] = {"sentinel": after, "files": scan,
                                 "at": time.monotonic() * 1000.0}
                break
        files = scan
    pairs = []
    for p in files:
        try:
            pairs.append((p, p.stat()))
        except OSError:
            continue   # 清单里的文件刚被删：当帧剔除，下一拍哨兵失配重建清单
    return pairs


def _transcripts_sorted(home=None):
    """新到旧的 [(path, stat)]：与 transcript_paths 同一排序（mtime 降序，稳定排序
    保留 glob 顺序），供聚合按与旧实现一致的顺序累加。"""
    pairs = _transcripts(home)
    pairs.sort(key=lambda ps: ps[1].st_mtime, reverse=True)
    return pairs


def transcript_paths(home=None):
    """所有会话 JSONL（新到旧）。目录结构 projects/<cwd-slug>/<sessionId>.jsonl。"""
    return [p for p, _st in _transcripts_sorted(home)]


def session_file(sid, home=None):
    """按 sessionId 找正文文件（可能分布在多个项目目录下）。"""
    root = projects_root(home)
    if not root.is_dir() or not sid:
        return None
    for p in root.glob(f"*/{sid}.jsonl"):
        if p.is_file():
            return p
    return None


def _norm_path(value):
    """路径比较归一：统一斜杠、去尾斜杠、小写（Windows 盘符/分隔符在记录里不一致）。"""
    return str(value or "").replace("\\", "/").rstrip("/").lower()


def _num(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return 0
    return int(value) if float(value).is_integer() else value


def _usage_of(rec):
    """取一条记录的用量与身份；不是模型调用返回 None。"""
    pd = rec.get("providerData")
    if not isinstance(pd, dict):
        return None
    raw = pd.get("rawUsage")
    if not isinstance(raw, dict):
        return None
    details_out = raw.get("completion_tokens_details") if isinstance(raw.get("completion_tokens_details"), dict) else {}
    details_in = raw.get("prompt_tokens_details") if isinstance(raw.get("prompt_tokens_details"), dict) else {}
    prompt = _num(raw.get("prompt_tokens")) or 0
    output = _num(raw.get("completion_tokens")) or 0
    reasoning = _num(details_out.get("reasoning_tokens")) or _num(raw.get("completion_thinking_tokens")) or 0
    cache_read = (_num(details_in.get("cached_tokens")) or _num(raw.get("prompt_cache_hit_tokens"))
                  or _num(raw.get("cache_read_input_tokens")) or 0)
    cache_write = (_num(raw.get("cache_creation_input_tokens"))
                   or _num(raw.get("prompt_cache_write_tokens")) or 0)
    return {
        "req": str(pd.get("conversationRequestId") or ""),
        "step": _num(pd.get("stepSeq")),
        "model": str(pd.get("model") or pd.get("requestModelId") or ""),
        "agent": str(pd.get("agent") or ""),
        "prompt": int(prompt),
        "output": int(output),
        "reasoning": int(reasoning),
        "cache_read": int(cache_read),
        "cache_write": int(cache_write),
        "credit": float(raw.get("credit") or 0.0),
        "ts": _num(rec.get("timestamp")) or 0,
    }


def _file_key(path, st):
    """文件身份键（完整缓存与摘要缓存共用）：path + mtime_ns + size + ino + dev。"""
    return (str(path), st.st_mtime_ns, st.st_size, st.st_ino, st.st_dev)


def _summary_put(key, cwd_norm):
    """记一条轻量摘要（LRU 有界）：cwd 归一化串，失败/无 cwd 记 \"\"。"""
    _SUMMARY[key] = cwd_norm
    _SUMMARY.move_to_end(key)
    while len(_SUMMARY) > _SUMMARY_MAX:
        _SUMMARY.popitem(last=False)


def _parse_weight(result):
    """粗粒度体积：请求/事件条数和。工具很重的会话（事件上万条）不能只按条目数算内存。"""
    return (len(result.get("requests") or []) + len(result.get("tool_events") or [])
            + len(result.get("turn_starts") or []) + len(result.get("tools") or []))


def _cache_get(key):
    """命中即移到最新端（LRU 触碰）。值是 (weight, result) 二元组，这里只还 result。"""
    hit = _CACHE.get(key)
    if hit is None:
        return None
    _CACHE.move_to_end(key)
    return hit[1]


def _cache_put(key, result):
    """插入并按 LRU 淘汰：条目数超 _CACHE_MAX 或体积超 _CACHE_WEIGHT_MAX 时从最旧端出。

    之前是「超限整表清空」：600 文件的真机项目必然超旧上限（512），缓存每帧自清、
    下一帧全部重解析（1.2k 次正文打开/帧）。LRU 只淘汰最旧条目，热会话常驻。"""
    global _CACHE_WEIGHT
    prev = _CACHE.get(key)
    if prev is not None:
        _CACHE_WEIGHT -= prev[0]
    weight = _parse_weight(result)
    _CACHE[key] = (weight, result)
    _CACHE_WEIGHT += weight
    _CACHE.move_to_end(key)
    while len(_CACHE) > _CACHE_MAX or (_CACHE_WEIGHT > _CACHE_WEIGHT_MAX and len(_CACHE) > 1):
        _k, (_evicted_w, _evicted_result) = _CACHE.popitem(last=False)
        _CACHE_WEIGHT -= _evicted_w


def parse_transcript(path, st=None):
    """解析单个会话正文 → {requests, turns, tool_calls, tool_errors, ...}。失败返回空结构。

    扫描是单趟顺序的：`trigger_ts` 记「上一条能触发模型调用的记录」（用户消息 / 工具结果），
    遇到带 rawUsage 的记录时，gen_ms = 该记录时间 − trigger_ts —— 即模型出字到出完，
    工具执行时间天然不含在内。同一步（request+step）可能在 reasoning 与 function_call
    两条记录里重复，按 key 去重，保留第一条的时间与最大的用量。"""
    path = Path(path)
    empty = {"requests": [], "turns": 0, "tool_calls": 0, "tool_errors": 0,
             "started": 0, "last_at": 0, "cwd": "", "model": "", "title": "",
             "credit": 0.0, "messages": 0, "tools": [], "tool_events": [],
             "turn_starts": []}
    if st is None:
        try:
            st = path.stat()
        except OSError:
            return empty
    # 键带 ino/dev：同 size 同 mtime_ns 的换文件替换（原子改名保存、mtime 一并带回）
    # 只剩 inode 可辨，少了它会把旧正文当新鲜缓存
    key = _file_key(path, st)
    hit = _cache_get(key)
    if hit is not None:
        if _SUMMARY.get(key) is None:   # 摘要被淘汰而完整缓存还在：顺手补回
            _summary_put(key, _norm_path(hit.get("cwd") or ""))
        return hit

    seen = {}
    order = []
    tools = {}
    pending = {}
    events = []
    turn_starts = []
    turns = tool_calls = tool_errors = 0
    started = last_at = 0
    cwd = model = title = ""
    trigger_ts = 0
    try:
        with path.open("r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(rec, dict):
                    continue   # 合法 JSON 但非对象（如数组行）：跳过，不让单行坏正文炸整帧
                rtype = rec.get("type")
                ts = _num(rec.get("timestamp")) or 0
                if rec.get("cwd") and not cwd:
                    cwd = str(rec["cwd"])
                if ts:
                    started = started or ts
                    last_at = max(last_at, ts)

                if rtype == "message":
                    if rec.get("role") == "user":
                        turns += 1
                        turn_starts.append(ts)
                        trigger_ts = ts or trigger_ts
                elif rtype == "ai-title":
                    title = str(rec.get("aiTitle") or title)
                elif rtype == "function_call":
                    tool_calls += 1
                    name = str(rec.get("name") or "?")
                    slot = tools.setdefault(name, {"name": name, "count": 0,
                                                   "errors": 0, "ms": 0})
                    slot["count"] += 1
                    if rec.get("callId"):
                        pending[rec["callId"]] = {"name": name, "ts": ts}
                    events.append({"ts": ts, "name": name, "error": False, "kind": "call"})
                elif rtype == "function_call_result":
                    failed = str(rec.get("status") or "").lower() not in ("completed", "ok", "success")
                    call = pending.pop(rec.get("callId"), None) or {}
                    name = call.get("name") or str(rec.get("name") or "?")
                    slot = tools.setdefault(name, {"name": name, "count": 0, "errors": 0, "ms": 0})
                    if failed:
                        tool_errors += 1
                        slot["errors"] += 1
                    started_ms = call.get("ts") or 0
                    if started_ms and ts > started_ms:      # 工具耗时：调用 → 结果
                        slot["ms"] += ts - started_ms
                    events.append({"ts": ts, "name": name, "error": failed, "kind": "result"})
                    trigger_ts = ts or trigger_ts      # 下一步模型调用的起点
                    continue

                usage = _usage_of(rec)
                if not usage:
                    continue
                usage_key = (usage["req"], usage["step"]) if usage["req"] else ("", usage["ts"])
                gen = (ts - trigger_ts) if trigger_ts and ts > trigger_ts else 0
                prev = seen.get(usage_key)
                if prev is None:
                    usage["gen_ms"] = gen if MIN_GEN_MS <= gen <= MAX_GEN_MS else 0
                    seen[usage_key] = usage
                    order.append(usage_key)
                elif usage["output"] > prev["output"]:
                    prev.update({k: usage[k] for k in ("prompt", "output", "reasoning",
                                                       "cache_read", "cache_write", "credit")})
                if not model:
                    model = usage["model"]
    except OSError:
        _summary_put(key, "")   # 读失败也记空摘要：同一文件身份不逐帧反复重试读盘
        return empty

    requests = [seen[k] for k in order]
    requests.sort(key=lambda r: r["ts"])
    for r in requests:
        r["tps"] = (round(r["output"] / (r["gen_ms"] / 1000.0), 1)
                    if r.get("gen_ms") and r["output"] else 0)
    result = {
        "requests": requests,
        "turns": turns,
        "tool_calls": tool_calls,
        "tool_errors": tool_errors,
        "started": started,
        "last_at": last_at,
        "cwd": cwd,
        "model": model,
        "title": title,
        "credit": round(sum(r["credit"] for r in requests), 4),
        "messages": len(requests),
        "tools": sorted(tools.values(), key=lambda t: -t["count"]),
        "tool_events": events,
        "turn_starts": turn_starts,
    }
    _cache_put(key, result)
    _summary_put(key, _norm_path(cwd))
    return result


def summarize(parsed):
    """把逐请求列表压成与 ZCode 快照同名的汇总字段。"""
    reqs = parsed.get("requests") or []
    tokens_in = sum(r["prompt"] for r in reqs)
    out = sum(r["output"] for r in reqs)
    rea = sum(r["reasoning"] for r in reqs)
    crd = sum(r["cache_read"] for r in reqs)
    cwr = sum(r["cache_write"] for r in reqs)
    total = tokens_in + out
    rated = [r for r in reqs if r.get("gen_ms")]
    rated_out = sum(r["output"] for r in rated)
    gen_ms = sum(r["gen_ms"] for r in rated)
    cost, cost_models, cost_unknown = cost_of_requests(reqs)
    return {
        "turns": parsed.get("turns", 0),
        "requests": len(reqs),
        "input": tokens_in,
        "output": out,
        "reasoning": rea,
        "cache_read": crd,
        "cache_write": cwr,
        "total": total,
        "tool_calls": parsed.get("tool_calls", 0),
        "tool_errors": parsed.get("tool_errors", 0),
        "credits": round(sum(r["credit"] for r in reqs), 4),
        "cost_usd": cost,
        "cost_models": cost_models,
        "cost_unknown": cost_unknown,
        "cost_partial": bool(cost_unknown),
        "avg_tps": round(rated_out / (gen_ms / 1000.0), 1) if gen_ms and rated_out else 0,
        "last_tps": rated[-1]["tps"] if rated else 0,
        "started": parsed.get("started", 0),
        "last_at": parsed.get("last_at", 0),
    }


def last_turn(parsed, max_steps=200):
    """最后一条请求所在轮（同一 request id）的汇总。"""
    reqs = parsed.get("requests") or []
    if not reqs:
        return {}
    req_id = reqs[-1]["req"]
    group = [r for r in reqs if req_id and r["req"] == req_id] or [reqs[-1]]
    group = group[-max_steps:]
    out = sum(r["output"] for r in group)
    rated = [r for r in group if r.get("gen_ms")]
    gen = sum(r["gen_ms"] for r in rated)
    cost, cost_models, cost_unknown = cost_of_requests(group)
    starts = parsed.get("turn_starts") or []
    start_ts = starts[-1] if starts else (group[0]["ts"] if group else 0)
    end_ts = parsed.get("last_at") or (group[-1]["ts"] if group else 0)
    # 本轮工具数：最后一条用户消息之后的所有调用事件；错误数结果事件
    events = [e for e in (parsed.get("tool_events") or [])
              if start_ts and start_ts <= e["ts"] <= end_ts]
    return {
        "requests": len(group),
        "retries": 0,
        "tool_calls": sum(1 for e in events if e.get("kind") == "call"),
        "tool_errors": sum(1 for e in events if e.get("kind") == "result" and e["error"]),
        "input": sum(r["prompt"] for r in group),
        "output": out,
        "reasoning": sum(r["reasoning"] for r in group),
        "cache_read": sum(r["cache_read"] for r in group),
        "cache_write": sum(r["cache_write"] for r in group),
        "total": sum(r["prompt"] + r["output"] for r in group),
        "cost_usd": cost,
        "cost_unknown": cost_unknown,
        "cost_models": cost_models,
        "cost_partial": bool(cost_unknown),
        "duration_ms": gen,
        "ttft_ms": 0,
        "started": group[0]["ts"] if group else 0,
        "ended": group[-1]["ts"] if group else 0,
        "avg_duration_ms": round(gen / len(group)) if group else 0,
        "avg_ttft_ms": 0,
        "tps": round(out / (gen / 1000.0), 1) if gen and out else 0,
        "rated_output": sum(r["output"] for r in rated),
        "unrated_output": out - sum(r["output"] for r in rated),
        "gen_ms": gen,
        "credits": round(sum(r["credit"] for r in group), 4),
    }


def aggregate_since(since_ms, home=None):
    """跨会话按时间窗聚合（今日/项目用）。只看窗口内有活动的文件，避免全量扫描。"""
    totals = {"requests": 0, "input": 0, "output": 0, "reasoning": 0, "cache_read": 0,
              "cache_write": 0, "total": 0, "credits": 0.0, "sessions": 0,
              "tool_calls": 0, "tool_errors": 0, "by_model": {}, "by_cwd": {},
              "cost_usd": None, "cost_unknown": [], "first_at": 0, "last_at": 0}
    for path, st in _transcripts_sorted(home):
        if st.st_mtime * 1000 < since_ms:
            continue
        parsed = parse_transcript(path, st=st)
        reqs = [r for r in parsed.get("requests") or [] if r["ts"] >= since_ms]
        if not reqs:
            continue
        totals["sessions"] += 1
        for r in reqs:
            if r["ts"]:
                if not totals["first_at"] or r["ts"] < totals["first_at"]:
                    totals["first_at"] = r["ts"]
                if r["ts"] > totals["last_at"]:
                    totals["last_at"] = r["ts"]
            totals["requests"] += 1
            totals["input"] += r["prompt"]
            totals["output"] += r["output"]
            totals["reasoning"] += r["reasoning"]
            totals["cache_read"] += r["cache_read"]
            totals["cache_write"] += r["cache_write"]
            totals["total"] += r["prompt"] + r["output"]
            totals["credits"] += r["credit"]
            m = totals["by_model"].setdefault(r["model"] or "?", {
                "model": r["model"] or "?", "requests": 0, "total": 0, "credits": 0.0,
                "input": 0, "output": 0, "cache_read": 0, "cache_write": 0})
            m["requests"] += 1
            m["total"] += r["prompt"] + r["output"]
            m["credits"] += r["credit"]
            m["input"] += r["prompt"]
            m["output"] += r["output"]
            m["cache_read"] += r["cache_read"]
            m["cache_write"] += r["cache_write"]
        key = _norm_path(parsed.get("cwd"))
        c = totals["by_cwd"].setdefault(key, {"requests": 0, "total": 0, "sessions": 0})
        c["sessions"] += 1
        c["requests"] += len(reqs)
        c["total"] += sum(r["prompt"] + r["output"] for r in reqs)
        totals["tool_calls"] += parsed.get("tool_calls", 0)
        totals["tool_errors"] += parsed.get("tool_errors", 0)
    totals["credits"] = round(totals["credits"], 4)
    total_cost, unknown = 0.0, []
    for m in totals["by_model"].values():
        usd, meta = model_cost(m["model"], m["input"], m["output"],
                               m["cache_read"], m["cache_write"])
        if usd is None:
            m["priced"] = False
            unknown.append(m["model"])
        else:
            m["priced"] = True
            m["cost_usd"] = usd
            m["rates"] = meta.get("rates")
            m["price_key"] = meta.get("key")
            total_cost += usd
    totals["cost_usd"] = round(total_cost, 8) if len(unknown) < len(totals["by_model"]) else None
    totals["cost_unknown"] = unknown
    totals["cost_partial"] = bool(unknown)
    totals["by_model"] = sorted(totals["by_model"].values(), key=lambda m: -m["total"])
    return totals


def aggregate_cwd(cwd, home=None):
    """同一工作区的跨会话聚合（项目累计）。先查轻量 cwd 摘要直通筛掉不匹配的文件，
    cwd 命中的才取完整解析结果（按文件身份缓存）。"""
    cwd = str(cwd or "")
    out = {"sessions": 0, "requests": 0, "turns": 0, "input": 0, "output": 0,
           "cache_read": 0, "total": 0,
           "credits": 0.0, "tool_calls": 0, "tool_errors": 0,
           "cost_usd": None, "cost_unknown": [], "cost_partial": False,
           "priced_sessions": 0, "first_at": 0, "last_at": 0, "models": []}
    if not cwd:
        return out
    cwd_norm = _norm_path(cwd)
    for path, st in _transcripts_sorted(home):
        # 轻量摘要直通：cwd 不匹配的文件不碰完整缓存、不读盘。摘要缺失才解析
        # （解析会同时填充两份缓存）；cwd 匹配的文件才取完整解析结果。
        norm = _SUMMARY.get(_file_key(path, st))
        if norm is not None and norm != cwd_norm:
            continue
        parsed = parse_transcript(path, st=st)
        if _norm_path(parsed.get("cwd")) != cwd_norm:
            continue
        summ = summarize(parsed)
        out["sessions"] += 1
        out["requests"] += summ["requests"]
        out["input"] += summ["input"]
        out["output"] += summ["output"]
        out["cache_read"] += summ["cache_read"]
        out["total"] += summ["total"]
        out["credits"] += summ["credits"]
        out["turns"] += summ["turns"]
        out["tool_calls"] += summ["tool_calls"]
        out["tool_errors"] += summ["tool_errors"]
        started, last = summ.get("started") or 0, summ.get("last_at") or 0
        if started and (not out["first_at"] or started < out["first_at"]):
            out["first_at"] = started
        if last > out["last_at"]:
            out["last_at"] = last
        # 按模型合并（同一模型可能出现在多个会话）
        by_model = {m["model"]: m for m in out["models"]}
        for m in summ.get("cost_models") or []:
            name = m.get("model") or "?"
            slot = by_model.get(name)
            if slot is None:
                slot = by_model[name] = {"model": name, "requests": 0, "input": 0,
                                         "output": 0, "priced": bool(m.get("priced")),
                                         "cost_usd": None, "rates": m.get("rates")}
                out["models"].append(slot)
            slot["requests"] += int(m.get("requests") or 0)
            slot["input"] += int(m.get("input") or 0)
            slot["output"] += int(m.get("output") or 0)
            if m.get("usd") is not None:
                slot["cost_usd"] = (slot["cost_usd"] or 0.0) + m["usd"]
        if summ.get("cost_usd") is not None:
            out["cost_usd"] = (out["cost_usd"] or 0.0) + summ["cost_usd"]
            out["priced_sessions"] += 1
        for name in summ.get("cost_unknown") or []:
            if name not in out["cost_unknown"]:
                out["cost_unknown"].append(name)
    out["credits"] = round(out["credits"], 4)
    if out["cost_usd"] is not None:
        out["cost_usd"] = round(out["cost_usd"], 8)
    for m in out["models"]:
        if m["cost_usd"] is not None:
            m["cost_usd"] = round(m["cost_usd"], 8)
    out["models"].sort(key=lambda m: -m["input"])
    out["cost_partial"] = bool(out["cost_unknown"])
    return out


def fmt(n):
    n = n or 0
    if n >= 1_000_000_000:
        return f"{n / 1e9:.2f}B"
    if n >= 1_000_000:
        return f"{n / 1e6:.2f}M"
    if n >= 1_000:
        return f"{n / 1e3:.1f}K"
    return str(int(n))


def render(sid=None, home=None):
    """CLI 文本报表（排查用）。"""
    path = session_file(sid, home) if sid else (transcript_paths(home) or [None])[0]
    if not path:
        return "未找到 WorkBuddy 会话正文（projects/*/*.jsonl）"
    parsed = parse_transcript(path)
    s = summarize(parsed)
    lt = last_turn(parsed)
    lines = [
        f"■ WorkBuddy 会话 {parsed.get('title') or path.stem}",
        f"  文件 {path}",
        f"  模型 {parsed.get('model') or '?'}  轮 {s['turns']}  请求 {s['requests']}  "
        f"工具 {s['tool_calls']}（错误 {s['tool_errors']}）",
        f"  input {fmt(s['input'])}（cache read {fmt(s['cache_read'])}）  "
        f"output {fmt(s['output'])}（思考 {fmt(s['reasoning'])}）  合计 {fmt(s['total'])}",
        f"  credit {s['credits']:.2f}  平均速度 {s['avg_tps']} t/s  最近一段 {s['last_tps']} t/s",
        f"  本轮 请求 {lt.get('requests', 0)}  合计 {fmt(lt.get('total', 0))}  "
        f"耗时 {round((lt.get('duration_ms') or 0) / 1000, 1)}s  {lt.get('tps', 0)} t/s",
    ]
    return "\n".join(lines)


if __name__ == "__main__":
    import sys
    print(render(sys.argv[1] if len(sys.argv) > 1 else None))
