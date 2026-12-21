#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""性能域（RaxBox Performance）合成夹具。

按宿主真实 schema 建临时库：列、约束、索引照实库只读探针抄录（不收触发器），写入确定性数据。
全部表驱动、无随机数、不含任何真实用户内容——标题、路径、待办正文都是占位串，性能域不读它们。
手算反例与期望值在 tests/helpers/perf_scenarios.json，Python 与 Node 两侧的指标测试共用同一份期望。

用法：
    from tests.helpers.perf_fixture import build
    db = build(tmp_dir, variant="full")        # 返回 pathlib.Path

变体：
    full            全部表与可选列
    legacy_schema   旧宿主形态：缺可选列与后加的表（见 LEGACY_DROP）
    empty           只有 schema，零行
    corrupt         不是 SQLite 的字节
    missing         不建文件
    scale:<N>       在 full 之上给 sess_scale 追加 N 条确定性请求与配套轮行（分页与压测用）
    mixed           full 的全部数据 + sess_mix 的跨模型请求（V4.1 数据池解耦用）
    models:<N>[:x]  在 full 之上给 sess_models 追加 N 个模型（Model-00…）的 12 个完成轮（V4.5 双栏
                    排行用）：数值确定性，时刻相对当前钟点——最近 11 轮锚在昨天及更早的本地 10:00、
                    最新一轮在几分钟前，今天／7 天／30 天窗口都读得到；加 :x 再混入四种边界身份
                    （同名不同供应商、仅子代理、未知身份、有请求无速度），见 _models_plan
"""
import json
import re
import sqlite3
import time
from pathlib import Path

T0 = 1_766_000_000_000            # 基准 epoch 毫秒；各轮按 HOUR 错开，互不重叠
HOUR = 3_600_000
PROVIDER = "acct-synthetic-plan"
FAST, REASON, COVER = "Model-Fast", "Model-Reason", "Model-Reason-Cover"
# mixed 变体专用的供应商与模型（A → B → A）；与 full 的身份完全隔离，基线互不串数
MIX_PROVIDER = "acct-synthetic-mix"
MIX_A, MIX_B = "Mix-A", "Mix-B"
# models:<N>[:x] 变体：N 个模型的供应商；:x 的同名不同供应商身份用它区分
MODELS_PROVIDER = "acct-synthetic-models"
MODELS_PROVIDER_B = "acct-synthetic-models-b"
MODELS_DAY_MS = 86400000
MODELS_LOCAL_HOUR = 10     # 最近 11 轮的本地钟点（昨天及更早，永远是完整过去日）
# 各会话数据的起始小时（相对 T0）：互不重叠，时间窗查询可以按小时隔离单个会话
BASE_H = {"a": 0, "b": 5, "hist": 6, "aux": 7, "ttft": 8, "retry": 9, "cover": 10, "reason": 11, "goal": 12,
          "scale": 20, "mix": 14}

SID = {
    "a": "sess_main_a", "b": "sess_main_b", "hist": "sess_hist_null_source", "aux": "sess_aux",
    "ttft": "sess_ttft", "retry": "sess_retry", "goal": "sess_goal", "scale": "sess_scale",
    "c1": "sess_subagent_c1", "c2": "sess_subagent_c2", "cover": "sess_cover", "reason": "sess_reason",
    "mix": "sess_mix", "models": "sess_models", "models_child": "sess_models_child",
}

# 宿主 schema（ZCode 4.2.0 代，27 条迁移；列名、约束、索引照实库探针抄录，缺省值与 CHECK 原样保留）
SCHEMA = """
CREATE TABLE session (
        id text primary key,
        project_id text not null,
        workspace_id text,
        parent_id text,
        slug text not null,
        directory text not null,
        path text,
        title text not null,
        version text not null,
        share_url text,
        summary_additions integer,
        summary_deletions integer,
        summary_files integer,
        summary_diffs text,
        revert text,
        permission text,
        time_created integer not null,
        time_updated integer not null,
        time_compacting integer,
        time_archived integer,
        task_type text not null default 'interactive',
        title_source text not null default 'first_input' check(title_source in ('default', 'first_input', 'generated', 'custom')),
        title_message_id text,
        time_title_updated integer,
        trace_id text,
        time_deleted integer,
        last_outcome text,
        owner_project_path text);
CREATE INDEX session_trace_idx ON session(trace_id);
CREATE INDEX session_task_type_idx ON session(task_type);
CREATE INDEX session_parent_idx ON session(parent_id);
CREATE INDEX session_workspace_idx ON session(workspace_id);
CREATE INDEX session_project_idx ON session(project_id);

CREATE TABLE model_usage (
        id text primary key,
        logical_request_id text not null,
        attempt_index integer not null default 0,
        session_id text not null references session(id) on delete cascade,
        turn_id text,
        trace_id text,
        span_id text,
        assistant_message_id text,
        parent_user_message_id text,
        query_source text not null,
        provider_id text not null,
        model_id text not null,
        variant text,
        agent text,
        mode text,
        task_type text,
        status text not null check(status in ('running', 'completed', 'error', 'cancelled')),
        started_at integer not null,
        first_token_at integer,
        completed_at integer,
        duration_ms integer,
        time_to_first_token_ms integer,
        finish_reason text,
        tool_call_count integer not null default 0,
        input_tokens integer not null default 0,
        output_tokens integer not null default 0,
        reasoning_tokens integer not null default 0,
        cache_creation_input_tokens integer not null default 0,
        cache_read_input_tokens integer not null default 0,
        provider_total_tokens integer,
        computed_total_tokens integer not null default 0,
        retry_count integer not null default 0,
        retryable integer not null default 0 check(retryable in (0, 1)),
        cancelled_by_user integer not null default 0 check(cancelled_by_user in (0, 1)),
        context_exceeded integer not null default 0 check(context_exceeded in (0, 1)),
        error_type text,
        error_code text,
        error_message text,
        raw_usage_json text,
        provider_metadata_json text);
CREATE INDEX model_usage_query_source_idx ON model_usage(query_source);
CREATE INDEX model_usage_trace_idx ON model_usage(trace_id);
CREATE INDEX model_usage_session_turn_idx ON model_usage(session_id, turn_id);
CREATE INDEX model_usage_started_model_idx ON model_usage(started_at, provider_id, model_id);

CREATE TABLE turn_usage (
        session_id text not null references session(id) on delete cascade,
        turn_id text not null,
        trace_id text,
        user_message_id text,
        status text not null check(status in ('running', 'completed', 'error', 'cancelled')),
        started_at integer not null,
        first_model_start_at integer,
        first_token_at integer,
        completed_at integer,
        duration_ms integer,
        time_to_first_token_ms integer,
        model_request_count integer not null default 0,
        model_retry_count integer not null default 0,
        tool_call_count integer not null default 0,
        tool_error_count integer not null default 0,
        input_tokens integer not null default 0,
        output_tokens integer not null default 0,
        reasoning_tokens integer not null default 0,
        cache_creation_input_tokens integer not null default 0,
        cache_read_input_tokens integer not null default 0,
        computed_total_tokens integer not null default 0,
        retryable integer not null default 0 check(retryable in (0, 1)),
        cancelled_by_user integer not null default 0 check(cancelled_by_user in (0, 1)),
        context_exceeded integer not null default 0 check(context_exceeded in (0, 1)),
        error_type text,
        error_code text,
        primary key(session_id, turn_id));
CREATE INDEX turn_usage_started_idx ON turn_usage(started_at);

CREATE TABLE tool_usage (
        id text primary key,
        session_id text not null references session(id) on delete cascade,
        turn_id text,
        trace_id text,
        tool_call_id text not null,
        tool_name text not null,
        side_effect_scope text,
        read_only integer check(read_only in (0, 1)),
        destructive integer check(destructive in (0, 1)),
        approval_status text,
        status text not null check(status in ('running', 'completed', 'error', 'cancelled')),
        started_at integer not null,
        first_output_at integer,
        completed_at integer,
        duration_ms integer,
        time_to_first_output_ms integer,
        exit_code integer,
        output_bytes integer not null default 0,
        stdout_bytes integer not null default 0,
        stderr_bytes integer not null default 0,
        truncated integer not null default 0 check(truncated in (0, 1)),
        retry_count integer not null default 0,
        retryable integer not null default 0 check(retryable in (0, 1)),
        cancelled_by_user integer not null default 0 check(cancelled_by_user in (0, 1)),
        error_type text,
        error_code text,
        error_message text);
CREATE INDEX tool_usage_session_turn_idx ON tool_usage(session_id, turn_id);
CREATE INDEX tool_usage_started_tool_idx ON tool_usage(started_at, tool_name);
CREATE UNIQUE INDEX tool_usage_session_tool_call_idx ON tool_usage(session_id, tool_call_id);

CREATE TABLE session_target (
        session_id text primary key references session(id) on delete cascade,
        target_id text not null,
        objective text not null,
        status text not null check(status in ('active', 'paused', 'budget_limited', 'complete')),
        token_budget integer,
        tokens_used integer not null default 0,
        time_used_seconds integer not null default 0,
        time_created integer not null,
        time_updated integer not null,
        summary_title text,
        active_input_id text,
        active_run_started_at integer,
        active_run_last_seen_at integer);

CREATE TABLE workflow_run (
        id text primary key,
        definition_id text,
        name text not null,
        kind text not null default 'script',
        parent_session_id text references session(id) on delete set null,
        cwd text not null,
        script_path text,
        script_hash text not null,
        args_json text,
        args_hash text,
        status text not null check(status in ('pending', 'running', 'paused', 'completed', 'failed', 'cancelled')),
        current_phase text,
        budget_total integer,
        budget_spent integer not null default 0,
        stats_json text,
        failure_json text,
        time_created integer not null,
        time_started integer,
        time_updated integer not null,
        time_completed integer);
CREATE INDEX workflow_run_definition_idx ON workflow_run(definition_id);
CREATE INDEX workflow_run_parent_session_idx ON workflow_run(parent_session_id);
CREATE INDEX workflow_run_cwd_status_idx ON workflow_run(cwd, status, time_updated desc);

CREATE TABLE workflow_activity (
        id text primary key,
        run_id text not null references workflow_run(id) on delete cascade,
        parent_activity_id text,
        call_index integer not null,
        call_path text not null,
        attempt integer not null default 1,
        type text not null,
        phase text,
        label text,
        input_hash text not null,
        prompt text,
        opts_json text,
        status text not null check(status in ('queued', 'running', 'completed', 'failed', 'skipped', 'cancelled', 'cached', 'lost')),
        child_session_id text references session(id) on delete set null,
        result_json text,
        error_json text,
        time_created integer not null,
        time_started integer,
        time_updated integer not null,
        time_completed integer,
        unique(run_id, call_path, attempt));
CREATE INDEX workflow_activity_child_session_idx ON workflow_activity(child_session_id);
CREATE INDEX workflow_activity_run_status_idx ON workflow_activity(run_id, status, call_index);


CREATE TABLE session_task_link (
        id text primary key,
        root_workflow_run_id text references workflow_run(id) on delete cascade,
        parent_link_id text references session_task_link(id) on delete cascade,
        activity_id text references workflow_activity(id) on delete set null,
        parent_session_id text references session(id) on delete set null,
        child_session_id text not null references session(id) on delete cascade,
        role text not null,
        depth integer not null default 0,
        path text not null,
        phase text,
        label text,
        agent_type text,
        model text,
        status text not null,
        time_created integer not null,
        time_updated integer not null,
        unique(child_session_id));
CREATE INDEX session_task_link_activity_idx ON session_task_link(activity_id);
CREATE INDEX session_task_link_parent_idx ON session_task_link(parent_link_id);
CREATE INDEX session_task_link_root_workflow_idx ON session_task_link(root_workflow_run_id, depth, path);

CREATE TABLE dwf_run (
        id text primary key,
        parent_session_id text,
        cwd text,
        name text,
        script_text text,
        script_hash text,
        args_json text,
        tool_call_id text,
        resumed_from text,
        caps_max_concurrency integer not null,
        spent_tokens integer not null default 0,
        status text not null check(status in ('pending', 'running', 'completed', 'failed', 'cancelled')),
        result_json text,
        failure_json text,
        time_created integer not null,
        time_updated integer not null);

CREATE TABLE dwf_node (
        id integer primary key autoincrement,
        run_id text not null references dwf_run(id) on delete cascade,
        site_id text not null,
        ordinal integer not null,
        kind text not null check(kind in ('ask', 'world-read', 'world-run', 'report', 'artifact')),
        actor_site_id text,
        actor_ordinal integer,
        actor_seq integer,
        input_hash text not null,
        input_json text,
        status text not null check(status in ('running', 'completed', 'failed')),
        result_json text,
        error_json text,
        stats_json text,
        message_boundary integer,
        artifact_id text,
        time_created integer not null,
        time_updated integer not null,
        unique(run_id, site_id, ordinal));

CREATE TABLE dwf_event (
        id integer primary key autoincrement,
        run_id text not null references dwf_run(id) on delete cascade,
        sequence integer not null,
        type text not null,
        payload_json text not null,
        time_created integer not null,
        unique(run_id, sequence));

CREATE INDEX dwf_run_cwd_idx ON dwf_run(cwd, time_updated);
CREATE INDEX dwf_run_parent_session_idx ON dwf_run(parent_session_id);
CREATE INDEX dwf_node_artifact_idx ON dwf_node(run_id, artifact_id);
CREATE INDEX dwf_node_run_idx ON dwf_node(run_id);

CREATE TABLE dwf_actor (
        id integer primary key autoincrement,
        run_id text not null references dwf_run(id) on delete cascade,
        site_id text not null,
        ordinal integer not null,
        name text,
        persona_json text,
        resolved_model text,
        session_id text,
        time_created integer not null,
        time_updated integer not null,
        unique(run_id, site_id, ordinal));

CREATE INDEX dwf_actor_run_idx ON dwf_actor(run_id);
CREATE INDEX dwf_event_artifact_idx ON dwf_event(run_id, json_extract(payload_json, '$.artifactId'), sequence);

CREATE TABLE session_runtime_presence (
        session_id text not null,
        owner_id text not null,
        process_id integer not null,
        primary key(session_id, owner_id));

CREATE TABLE todo (
        session_id text not null references session(id) on delete cascade,
        content text not null,
        status text not null,
        priority text not null,
        position integer not null,
        time_created integer not null,
        time_updated integer not null,
        primary key(session_id, position));

CREATE INDEX todo_session_idx ON todo(session_id);

CREATE TABLE message (
        id text primary key,
        session_id text not null references session(id) on delete cascade,
        time_created integer not null,
        time_updated integer not null,
        data text not null,
        sequence integer);
CREATE INDEX message_session_sequence_idx ON message(session_id, sequence, time_created, id);
CREATE INDEX message_session_time_created_id_idx ON message(session_id, time_created, id);

CREATE TABLE part (
        id text primary key,
        message_id text not null references message(id) on delete cascade,
        session_id text not null,
        time_created integer not null,
        time_updated integer not null,
        data text not null,
        sequence integer);
CREATE INDEX part_session_message_sequence_idx ON part(session_id, message_id, sequence);
CREATE INDEX part_message_sequence_idx ON part(message_id, sequence, time_created, id);
CREATE INDEX part_session_idx ON part(session_id);
CREATE INDEX part_message_id_id_idx ON part(message_id, id);

CREATE TABLE session_entry (
        id text primary key,
        session_id text not null references session(id) on delete cascade,
        type text not null,
        time_created integer not null,
        time_updated integer not null,
        data text not null);
CREATE INDEX session_entry_time_created_idx ON session_entry(time_created);
CREATE INDEX session_entry_session_type_idx ON session_entry(session_id, type);
CREATE INDEX session_entry_session_idx ON session_entry(session_id);
"""

# 旧宿主形态要摘掉的列与整表（可选列一律由读方按 PRAGMA table_info 探测后降级）
LEGACY_DROP = {
    "col": {
        "model_usage": ["logical_request_id", "attempt_index", "trace_id", "span_id", "variant", "mode",
                        "task_type", "cancelled_by_user", "error_type", "error_code"],
        "turn_usage": ["trace_id", "cancelled_by_user", "error_type", "error_code"],
        "tool_usage": ["trace_id", "first_output_at", "time_to_first_output_ms", "exit_code", "output_bytes",
                       "stdout_bytes", "stderr_bytes", "truncated", "cancelled_by_user", "error_type", "error_code",
                       "error_message"],
        "session": ["trace_id", "time_deleted", "last_outcome", "owner_project_path", "task_type"],
    },
    "table": ["session_target", "workflow_run", "workflow_activity", "session_task_link", "dwf_run", "dwf_node",
              "dwf_event", "dwf_actor", "session_runtime_presence"],
}


def _req(rid, sid, tid, st, ft, ct, out, source="main_turn", model=FAST, status="completed", **kw):
    """一条 model_usage 行。duration_ms 与 ttft 由三个时间列推出（实库恒等式，探针实证）。
    ft 为 None 表示无首字（ttft NULL）；ft == st 表示首字即开始（ttft 记 NULL，不进 TTFT 样本）。"""
    row = {
        "id": rid, "logical_request_id": "lr-" + rid, "session_id": sid, "turn_id": tid,
        "trace_id": "tr-" + sid, "span_id": "sp-" + rid, "query_source": source,
        "provider_id": PROVIDER, "model_id": model, "status": status,
        "started_at": st, "first_token_at": ft, "completed_at": ct, "duration_ms": ct - st,
        "time_to_first_token_ms": (ft - st) if (ft is not None and ft > st) else None,
        "finish_reason": "stop" if status == "completed" else None,
        "input_tokens": 2000, "output_tokens": out, "reasoning_tokens": 0,
        "cache_read_input_tokens": 1800, "computed_total_tokens": 2000 + out,
        "tool_call_count": 0, "retry_count": 0, "cancelled_by_user": 0, "context_exceeded": 0,
        "error_type": None, "error_code": None, "error_message": None, "agent": "zcode-agent",
    }
    row.update(kw)
    return row


def _tool(tid, sid, turn, st, ct, name="Bash", exec_ms=None, **kw):
    """一条 tool_usage 行。exec_ms 是宿主上报的执行时长（≤ 墙钟）；缺省等于墙钟。"""
    wall = (ct - st) if ct is not None else None
    row = {
        "id": "tl-" + tid, "session_id": sid, "turn_id": turn, "tool_call_id": "tc-" + tid, "tool_name": name,
        "approval_status": "none", "status": "completed" if ct is not None else "running",
        "started_at": st, "first_output_at": ct, "completed_at": ct,
        "duration_ms": wall if exec_ms is None else exec_ms,
        "time_to_first_output_ms": wall if exec_ms is None else exec_ms,
        "side_effect_scope": "workspace", "read_only": 0, "destructive": 0,
        "exit_code": 0 if ct is not None else None, "truncated": 0, "retry_count": 0, "cancelled_by_user": 0,
        "error_type": None, "error_code": None, "error_message": None,
    }
    row.update(kw)
    return row


def _turn(sid, tid, st, ct, requests, tools=0, **kw):
    row = {
        "session_id": sid, "turn_id": tid, "status": "completed", "started_at": st, "first_model_start_at": st,
        "first_token_at": st, "completed_at": ct, "duration_ms": ct - st, "time_to_first_token_ms": None,
        "model_request_count": requests, "model_retry_count": 0, "tool_call_count": tools, "tool_error_count": 0,
        "input_tokens": 2000 * requests, "output_tokens": 0, "reasoning_tokens": 0, "cache_creation_input_tokens": 0,
        "cache_read_input_tokens": 1800 * requests, "computed_total_tokens": 2000 * requests,
        "cancelled_by_user": 0, "context_exceeded": 0, "error_type": None, "error_code": None,
    }
    row.update(kw)
    return row


def _session_row(sid, parent=None, task_type="interactive", project="proj-synthetic", created=T0 - HOUR):
    return {"id": sid, "project_id": project, "parent_id": parent, "slug": sid.replace("_", "-"),
            "directory": "/synthetic/project", "title": "synthetic session", "version": "4.2.0",
            "time_created": created, "time_updated": T0 + 12 * HOUR, "task_type": task_type,
            "last_outcome": "completed"}


def _sessions(extra=()):
    rows = []
    for key in ("a", "b", "hist", "aux", "ttft", "retry", "goal", "scale", "cover", "reason"):
        rows.append(_session_row(SID[key]))
    rows.append(_session_row(SID["c1"], parent=SID["a"], task_type="subagent_child"))
    rows.append(_session_row(SID["c2"], parent=SID["a"], task_type="subagent_child"))
    for sid in extra:
        rows.append(_session_row(sid))
    return rows


def at(key, hour=0):
    """会话 key 的数据基址（再偏 hour 小时的轮用）。"""
    return T0 + (BASE_H[key] + hour) * HOUR


def _model_usage():
    a, rows = SID["a"], []
    # 手算反例 1（加权）：1000/10s=100、1000/2s=500，加权 2000/12s=166.6667；第三条缺窗口不进分子分母
    base = at("a")
    rows += [
        _req("w1", a, "turn_weighted", base, base + 1000, base + 11000, 1000),
        _req("w2", a, "turn_weighted", base + 12000, base + 13000, base + 15000, 1000),
        _req("w3", a, "turn_weighted", base + 20000, None, base + 30000, 300),
    ]
    # 手算反例 2（并行）：A[0,15)、B[5,20)，首字即开始（区间反例与手算值逐项相等）
    base = at("a", 1)
    rows += [
        _req("p1", a, "turn_parallel", base, base, base + 15000, 1500),
        _req("p2", a, "turn_parallel", base + 5000, base + 5000, base + 20000, 1500),
    ]
    # 手算反例 3（混合）：生成[0,8)、工具[5,12)、墙钟 15
    base = at("a", 2)
    rows += [_req("m1", a, "turn_mixed", base, base, base + 8000, 800)]
    # 进行中的轮：轮行未落库，只有一条 running 的工具行（负值哨兵与缺 completed_at 同实库）
    base = at("a", 3)
    rows += [_req("live1", a, "turn_live", base, base + 900, base + 5000, 500)]
    # 可靠性：8 成功 / 1 失败 / 1 取消
    b, base = SID["b"], at("b")
    for i in range(8):
        rows.append(_req("r%d" % i, b, "turn_rel", base + i * 20000, base + i * 20000 + 1000,
                         base + i * 20000 + 11000, 1000))
    rows.append(_req("r8", b, "turn_rel", base + 160000, base + 161000, base + 165000, 0, status="error",
                     error_type="server_error", finish_reason=None))
    rows.append(_req("r9", b, "turn_rel", base + 180000, base + 181000, base + 183000, 120, status="cancelled",
                     cancelled_by_user=1, error_type="cancelled", finish_reason=None))
    # 历史主请求：query_source 为 NULL（语义同主请求，不可归并改写）。现行 schema 该列非空，
    # NULL 只出现在旧宿主迁移过来的库——所以这两行只进 legacy_schema 变体（build 里过滤）。
    base = at("hist")
    rows += [
        _req("h1", SID["hist"], "turn_h", base, base + 1000, base + 11000, 1000, source=None),
        _req("h2", SID["hist"], "turn_h", base + 15000, base + 16000, base + 18000, 1000, source="main_turn"),
    ]
    # 辅助请求：无轮、无首字
    rows += [
        _req("x1", SID["aux"], None, at("aux"), None, at("aux") + 2000, 20, source="session_title"),
        _req("x2", SID["aux"], None, at("aux") + 10000, None, at("aux") + 12000, 30, source="compact"),
    ]
    # 首字延迟梯度：1.0s … 3.9s，各 10s 生成
    base = at("ttft")
    for i in range(30):
        st = base + i * 60000
        rows.append(_req("t%02d" % i, SID["ttft"], "turn_ttft_%02d" % (i // 10), st, st + 1000 + i * 100,
                         st + 11000 + i * 100, 1000))
    # 重试：10 条里 3 条 retry_count>0，其中完成行上留着重试前的错误类型（实库形态）
    base = at("retry")
    for i in range(10):
        st = base + i * 30000
        extra = {"retry_count": i, "error_type": "rate_limited"} if i in (2, 5, 9) else {}
        rows.append(_req("q%d" % i, SID["retry"], "turn_retry", st, st + 1000, st + 11000, 1000, **extra))
    # 首块即落章三态：ttft 随推理 token 不变（斜率 0，covers 成立）与线性增长（斜率 10ms/token，不成立）
    for i in range(6):
        stc, stn = at("cover") + i * 40000, at("reason") + i * 40000
        rows.append(_req("cv%d" % i, SID["cover"], "turn_cover", stc, stc + 2000, stc + 2000 + 4000 + i * 1000,
                         400 + i * 100, model=COVER, reasoning_tokens=100 * (i + 1)))
        rows.append(_req("rs%d" % i, SID["reason"], "turn_reason", stn, stn + 1000 + 1000 * i,
                         stn + 1000 + 1000 * i + 3000, 300, model=REASON, reasoning_tokens=100 * (i + 1)))
    # 子代理会话：c1、c2 各一轮两请求，时间上与父会话的并行轮重叠（跨会话树用）
    for key, off in (("c1", 1000), ("c2", 6000)):
        base = at("a", 1) + off
        for i in range(2):
            st = base + i * 5000
            rows.append(_req("%s_%d" % (key, i), SID[key], "turn_%s" % key, st, st + 800, st + 4800, 400,
                             source="subagent", agent="zcode-general-purpose"))
    return rows


def _turn_usage():
    a, b, rows = SID["a"], SID["b"], []
    rows += [
        _turn(a, "turn_weighted", at("a"), at("a") + 30000, 3, output_tokens=2300),
        _turn(a, "turn_parallel", at("a", 1), at("a", 1) + 20000, 2, output_tokens=3000),
        _turn(a, "turn_mixed", at("a", 2), at("a", 2) + 15000, 1, tools=1, output_tokens=800),
        _turn(b, "turn_rel", at("b"), at("b") + 183000, 10, output_tokens=8120),
    ]
    for i in (0, 10, 20):   # 首字延迟梯度三轮，每轮十条请求
        first = at("ttft") + i * 60000
        last = at("ttft") + (i + 9) * 60000 + 11000 + (i + 9) * 100
        rows.append(_turn(SID["ttft"], "turn_ttft_%02d" % (i // 10), first, last, 10, output_tokens=10000))
    return rows


def _tool_usage():
    a, rows = SID["a"], []
    base = at("a", 2)
    rows.append(_tool("m1", a, "turn_mixed", base + 5000, base + 12000))
    base = at("a", 3)
    rows.append(_tool("live", a, "turn_live", base + 6000, None, name="Read", duration_ms=-1, time_to_first_output_ms=-1))
    # 宿主上报的执行时长小于墙钟（等用户类工具）与出错行
    rows.append(_tool("ask", a, "turn_weighted", at("a") + 31000, at("a") + 31000 + 180000, name="AskUserQuestion", exec_ms=14000,
                      side_effect_scope="userInteraction"))
    rows.append(_tool("err", a, "turn_weighted", at("a") + 320000, at("a") + 320000 + 3000, exit_code=1, status="error",
                      error_type="tool_execution_failed"))
    return rows


def _goal_rows():
    g, base = SID["goal"], at("goal")
    targets = [{"session_id": g, "target_id": "tg-1", "objective": "synthetic objective", "status": "active",
                "token_budget": None, "tokens_used": 12345, "time_used_seconds": 900,
                "time_created": base, "time_updated": base + 900000, "active_run_started_at": base + 800000,
                "active_run_last_seen_at": base + 900000}]
    todos = [{"session_id": g, "content": "synthetic todo %d" % i, "status": "completed" if i < 2 else "pending",
              "priority": "medium", "position": i, "time_created": base + i, "time_updated": base + i}
             for i in range(3)]
    runs = [{"id": "dwf-1", "parent_session_id": g, "name": "synthetic", "script_hash": "h", "caps_max_concurrency": 3,
             "spent_tokens": 999, "status": "running", "time_created": base, "time_updated": base + 1000}]
    nodes = [{"run_id": "dwf-1", "site_id": "s%d" % i, "ordinal": 0, "kind": "ask", "input_hash": "ih%d" % i,
              "status": "completed", "time_created": base + i, "time_updated": base + 10 + i} for i in range(2)]
    events = [{"run_id": "dwf-1", "sequence": i, "type": t, "payload_json": "{}", "time_created": base + i}
              for i, t in enumerate(("run-started", "node-queued", "node-dispatched", "node-settled", "run-settled"))]
    actors = [{"run_id": "dwf-1", "site_id": "s%d" % i, "ordinal": 0, "session_id": SID["c%d" % (i + 1)],
               "time_created": base, "time_updated": base} for i in range(2)]
    links = [{"id": "lk-%d" % i, "parent_session_id": g, "child_session_id": SID["c%d" % (i + 1)], "role": "workflow_actor",
              "depth": 0, "path": "/s%d/0" % i, "status": "running", "time_created": base, "time_updated": base}
             for i in range(2)]
    presence = [{"session_id": a, "owner_id": "own", "process_id": 1} for a in (SID["a"], SID["c1"], SID["c2"])]
    return {"session_target": targets, "todo": todos, "dwf_run": runs, "dwf_node": nodes, "dwf_event": events,
            "dwf_actor": actors, "session_task_link": links, "session_runtime_presence": presence}


def _scale_rows(count):
    """sess_scale 的确定性请求：每条 30 秒一条、50 条一轮；id 零填充，字典序即数值序。"""
    base = at("scale")
    return [_req("s%08d" % i, SID["scale"], "turn_scale_%04d" % (i // 50), base + i * 30000, base + i * 30000 + 1000,
                 base + i * 30000 + 11000, 1000 + (i % 7)) for i in range(count)]


def _scale_turns(count):
    """scale: 变体的轮行：与 _scale_rows 的 turn_id（每 50 条一轮）一一对应，起止取该轮
    首末请求的时刻。只随 scale: 变体落库——full／mixed 等既有变体的任何数字都不动。"""
    base = at("scale")
    rows = []
    for i in range((count + 49) // 50):
        first = i * 50
        last = min(first + 50, count) - 1
        rows.append(_turn(SID["scale"], "turn_scale_%04d" % i,
                          base + first * 30000, base + last * 30000 + 11000,
                          last - first + 1))
    return rows


def _mix_rows():
    """mixed 变体追加：sess_mix 的跨模型请求（A → B → A，i=1…14）与一条无首字行 mx0
    （2026-12-18 起回退 started 窗、可评 100/5s=20 t/s；此前为缺生成窗口的无效行）。
    全部时刻落在 full 用不到的 hour 14 基准、身份用专用供应商，任何既有
    会话的数字都不受影响。每条 started 隔 60s、首字 +1s、生成窗口 4s、输出 400+10i
    （tps = 100+2.5i）、e2e 5s；mx8 的 ttft 上报为 NULL（first_token_at 照常有值，
    仍 eligible）。"""
    base = at("mix")
    rows = [_req("mx0", SID["mix"], "turn_mx1", base - 60000, None, base - 55000, 100,
                 model=MIX_A, provider_id=MIX_PROVIDER)]
    for i in range(1, 15):
        st = base + (i - 1) * 60000
        row = _req("mx%d" % i, SID["mix"],
                   "turn_mx1" if i <= 4 else "turn_mx2" if i <= 7 else "turn_mx3" if i <= 11 else "turn_mx4",
                   st, st + 1000, st + 5000, 400 + 10 * i,
                   model=MIX_A if (i <= 5 or i >= 10) else MIX_B, provider_id=MIX_PROVIDER)
        if i == 8:
            row["time_to_first_token_ms"] = None
        rows.append(row)
    return rows


def _mix_turns():
    """mixed 变体的轮行：起止取该轮首末请求的时刻，请求计数含无效行（mx0 也在
    turn_mx1），其余计数 0，不给工具行。"""
    base = at("mix")
    return [
        _turn(SID["mix"], "turn_mx1", base - 60000, base + 185000, 5),
        _turn(SID["mix"], "turn_mx2", base + 240000, base + 365000, 3),
        _turn(SID["mix"], "turn_mx3", base + 420000, base + 605000, 4),
        _turn(SID["mix"], "turn_mx4", base + 660000, base + 785000, 3),
    ]


def _models_plan(count, extras=False, now=None):
    """models:<N>[:x] 变体的全部行（请求、轮、子会话、Agent 派发回执），数值确定性：
    · Model-00 的首两条请求＝加权反例（100tok/1s＋900tok/3s → 250.0，不是 200）；
    · Model-{N-1} 是最快的模型（1200tok/4s → 300.0），却只有 2 条请求（按请求数排在第五名之后）；
    · 其余 Model-i 每条 (30+2i)×4 tok / 4s → 30+2i t/s（i ≤ 63 时不超过 156，恒慢于最快模型）；
    · 普通身份分摊在最近 11 轮里（每轮 ≤12 个身份，轮块 model_stats 不折并），最新一轮是今天。
    :x 再混入：Model-02 有请求无速度（2026-12-18 起单缺首字回退 started 窗可评、缺
    started_at 又会被按缺端点剔除，改为未完成 status=error 当真正不可评分的原因）；
    Model-03 只以确认归属的子代理
    请求出现（子会话 sess_models_child，Agent 派发回执指向最新一轮）；供应商 B 下的同名
    Model-01（500tok/2.5s → 200.0）；一条供应商与模型名都是空串的未知身份请求；一个中文名身份
    「星火-认知模型」（360tok/3s → 120.0）。请求的 model_id、
    输出、窗口都从本函数的返回值对账，测试不另抄一份。"""
    now = int(time.time() * 1000) if now is None else int(now)
    lt = time.localtime(now / 1000.0)
    day0 = int(time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, 0, 0, 0, 0, 0, -1)) * 1000)   # 本地今天 00:00
    sid = SID["models"]
    child = SID["models_child"]
    names = ["Model-%02d" % i for i in range(count)]
    plain = names[:-1] if count >= 2 else names
    per = max(1, -(-len(plain) // 11))
    with_child = bool(extras and count >= 4)
    rows, turns, tools, parts = [], [], [], []
    serial = [0]

    def add_req(session, tid, start, out, gen, model, provider=MODELS_PROVIDER, window=True, source="main_turn"):
        serial[0] += 1
        rid = "mq%04d" % serial[0]
        ft = start + 500 if window else None
        ct = start + 500 + gen if window else start + 20000
        # 无速度行（2026-12-18 起单缺首字回退 started 窗可评、started_at 缺失会被按缺端点
        # 整行剔除，都不再「有请求无速度」）：改用未完成（status=error → not_completed）
        # 当真正不可评分的原因，时刻/输出/轮墙钟几何逐值不变
        rows.append(_req(rid, session, tid, start, ft, ct, out, source=source, model=model,
                         provider_id=provider, **({} if window else {"status": "error"})))
        return ct

    def run_turn(tid, start, spec, min_end=0):
        """spec＝[(model, provider, [(out, gen_ms) …], 有窗口)]，主线程请求首尾相接（间隔 1s）；
        轮行起止＝[start, max(末请求完成＋1s, min_end)]，子代理行与派发回执都落在墙钟内。"""
        cursor, n = start, 0
        for model, provider, pairs, window in spec:
            for out, gen in pairs:
                cursor = add_req(sid, tid, cursor, out, gen, model, provider, window) + 1000
                n += 1
        end = max(cursor, min_end)
        turns.append(_turn(sid, tid, start, end, n))
        return end

    # 历史轮（最多 11 个，昨天及更早的本地 10:00，一天一轮）：身份不足 11 个时循环复用，
    # 身份多时每轮 per 个；整轮没有主线程请求（只有子代理身份）就不建轮
    specs, arith = [], []   # arith：加权反例只在 Model-00 第一次出现时出一次
    for k in range(11):
        idx = [k % len(plain)] if (per == 1 and plain) else list(range(k * per, min((k + 1) * per, len(plain))))
        spec = []
        for i in idx:
            if i == 0 and not arith:
                arith.append(1)
                spec.append((names[0], MODELS_PROVIDER, [(100, 1000), (900, 3000)], True))
            elif extras and i == 2:
                spec.append((names[2], MODELS_PROVIDER, [(700, 0)] * 3, False))   # 无速度：未完成（not_completed），窗口在场也不评
            elif extras and i == 3:
                continue   # 仅子代理：不占主线程
            else:
                spec.append((names[i], MODELS_PROVIDER, [((30 + 2 * i) * 4, 4000)] * 3, True))
        if spec:
            specs.append(spec)
    for j, spec in enumerate(specs):
        start = day0 - (len(specs) - j) * MODELS_DAY_MS + MODELS_LOCAL_HOUR * 3600000
        run_turn("turn_models_%02d" % j, start, spec)
    # 最新一轮（今天、几分钟前）：未知身份 → 最快模型 → 供应商 B 的同名 Model-01；子代理请求并行
    latest = "turn_models_11"
    start = now - 150000
    spec = []
    if extras:
        spec.append(("", "", [(400, 4000)], True))   # 未知身份：provider/model 都是空串（列非空，实库的「无身份」形态）
    if count >= 2:
        # count=4 时 names[count-1]＝「最快模型」与上面「仅子代理」的 Model-03 是同一身份（1200tok×2 会同时
        # 给到它，破坏「仅子代理」前提）；现役调用方只用 1/2/5/10/20/50/65，别用 4。
        spec.append((names[count - 1], MODELS_PROVIDER, [(1200, 4000)] * 2, True))
    else:
        spec.append((names[0], MODELS_PROVIDER, [(120, 4000)] * 3, True))
    if extras:   # 中文名身份（搜索用中文与输入法要用）：360tok/3s → 120.0；排在供应商 B 的同名身份之前，最后一条主请求仍是后者
        spec.append(("星火-认知模型", MODELS_PROVIDER, [(360, 3000)], True))
    if extras and count >= 2:
        spec.append((names[1], MODELS_PROVIDER_B, [(500, 2500)] * 2, True))
    run_turn(latest, start, spec, min_end=start + 14000 if with_child else 0)
    sessions = [_session_row(sid)]
    if with_child:
        for j, out in enumerate((240, 360)):   # 80.0 与 120.0 → 加权 600tok/6s = 100.0
            st = start + 3000 + j * 4000
            add_req(child, "turn_models_child_%d" % j, st, out, 3000, names[3], source="subagent")
        tools.append(_tool("magent", sid, latest, start + 1000, start + 12000, name="Agent", tool_call_id="mcall-1"))
        parts.append({"id": "mpart-1", "message_id": "mmsg-1", "session_id": sid, "time_created": start,
                      "time_updated": start, "sequence": 1,
                      "data": json.dumps({"type": "tool", "tool": "Agent", "callID": "mcall-1",
                                          "metadata": {"childSessionId": child},
                                          "state": {"input": {"description": "d", "prompt": "p"}, "output": ""}},
                                         separators=(",", ":"))})
        sessions.append(_session_row(child, parent=sid, task_type="subagent_child"))
    return {"requests": rows, "turns": turns, "tools": tools, "parts": parts, "session_rows": sessions,
            "day0": day0, "latest_turn": latest, "names": names}


def _legacy_schema():
    """按 LEGACY_DROP 摘列、摘表后的 schema。夹具的列定义一行一列，删列即删整行；
    建在被摘表或被摘列上的索引一并摘掉；旧宿主的 query_source 可空。"""
    out = []
    for stmt in SCHEMA.split(";"):
        text = stmt.strip()
        if not text:
            continue
        if text.startswith("CREATE TABLE"):
            name = re.match(r'CREATE TABLE "?([A-Za-z_]+)"?', text).group(1)
            if name in LEGACY_DROP["table"]:
                continue
            drop = set(LEGACY_DROP["col"].get(name, ()))
            lines = text.split("\n")
            while lines and not lines[-1].strip():
                lines.pop()
            closed_inline = lines[-1].rstrip().endswith(")")        # 建表语句的收尾括号挂在末行
            kept = [ln for ln in lines if ln.strip().split(" ", 1)[0].split("(", 1)[0] not in drop]
            kept = [ln for ln in kept if ln.strip()]
            if kept[-1] is not lines[-1] or not closed_inline:
                kept[-1] = kept[-1].rstrip().rstrip(",")
                kept.append(")")
            text = "\n".join(kept)
            text = text.replace("query_source text not null", "query_source text")
        else:
            idx = re.match(r'CREATE (?:UNIQUE )?INDEX "?([A-Za-z_]+)"? ON "?([A-Za-z_]+)"?\(([^)]*)\)', text)
            if idx is None:
                raise ValueError("unexpected schema statement: " + text[:60])
            on, cols = idx.group(2), [c.strip() for c in idx.group(3).split(",")]
            if on in LEGACY_DROP["table"] or any(c in LEGACY_DROP["col"].get(on, ()) for c in cols):
                continue
        out.append(text)
    return ";\n".join(out) + ";"


def build(directory, variant="full"):
    """在 directory 下建 db.sqlite 并返回路径。variant 见模块头。"""
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / "db.sqlite"
    if path.exists():
        path.unlink()
    if variant == "missing":
        return path
    if variant == "corrupt":
        path.write_bytes(b"this is not a sqlite database at all\n" * 64)
        return path
    schema = SCHEMA if variant != "legacy_schema" else _legacy_schema()
    con = sqlite3.connect(str(path))
    con.row_factory = sqlite3.Row
    try:
        con.executescript(schema)
        con.execute("PRAGMA journal_mode=wal")
        if variant != "empty":
            legacy = variant == "legacy_schema"
            data = [r for r in _model_usage() if legacy or r["query_source"] is not None]
            scale_count = int(variant.split(":", 1)[1]) if variant.startswith("scale:") else 0
            if scale_count:
                data += _scale_rows(scale_count)
            mixed = variant == "mixed"
            if mixed:
                data += _mix_rows()
            plan = None
            if variant.startswith("models:"):   # models:<N> 与 models:<N>:x（时刻相对当前钟点）
                fields = variant.split(":")
                plan = _models_plan(int(fields[1]), extras=len(fields) > 2 and fields[2] == "x")
                data += plan["requests"]
            _insert(con, "session", _sessions((SID["mix"],) if mixed else ()) + (plan["session_rows"] if plan else []))
            _insert(con, "model_usage", data)
            _insert(con, "turn_usage", _turn_usage() + (_mix_turns() if mixed else [])
                    + (_scale_turns(scale_count) if scale_count else [])
                    + (plan["turns"] if plan else []))
            _insert(con, "tool_usage", _tool_usage() + (plan["tools"] if plan else []))
            if plan:
                _insert(con, "part", plan["parts"])
            for table, rows in _goal_rows().items():
                _insert(con, table, rows)
        con.commit()
    finally:
        con.close()
    return path


def _insert(con, table, rows):
    """按表的实际列插入：旧宿主变体缺列自动跳过该列，缺整表则整表跳过。"""
    if not rows:
        return
    cols = [r[1] for r in con.execute("PRAGMA table_info(%s)" % table)]
    if not cols:
        return
    present = set()
    for r in rows:
        present.update(r)
    common = [c for c in cols if c in present]          # 列序跟表走；任一行带的可选列都要进（不能只看首行）
    sql = "INSERT INTO %s (%s) VALUES (%s)" % (table, ",".join(common), ",".join("?" * len(common)))
    con.executemany(sql, [tuple(r.get(c) for c in common) for r in rows])


def scenarios():
    """手算期望值（与 tests/helpers/perf_scenarios.json 同一份内容）。"""
    here = Path(__file__).resolve().parent
    return json.loads((here / "perf_scenarios.json").read_text(encoding="utf-8"))


if __name__ == "__main__":   # 手工铺一份到目录里看：python3 tests/helpers/perf_fixture.py <dir> [variant]
    import sys
    print(build(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "full"))
