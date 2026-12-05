# -*- coding: utf-8 -*-
"""RaxBox Foundation S02：Fake Host 真实 in-memory reader（specs/raxbox-foundation.md §3.1）。

与 tests/hosts/fake_host.py（声明式模板，门 2 禁 sqlite3）分工：本文件是**可执行**的
测试夹具——内存 SQLite + model_usage schema 子集，经 zusage.registry_register 注入
运行时注册表（生产代码从不注入），由 zusage.open_registered 与旧 connect 走同一
_adapter_open 分派。独立 ID "fake-contract"：不冒充 zcode（连接标记是自身 id，
host_of 原样返回），渲染层按 host_of 等值判断自然走通用非 WB 分支。

边界：仅测试使用；绝不 import 进 zusage.py / usage_mcp.py 的任何路径。
门 2 白名单只扫描模板 fake_host.py，不约束本文件（新增依赖属夹具自有权）。
"""
import importlib.util
import sqlite3
from pathlib import Path

_REPO = Path(__file__).resolve().parents[2]
FAKE_HOST_ID = "fake-contract"


def _load_zusage():
    """加载仓库根 zusage.py（可选伴随模块按其自身 try/except 语义降级）。"""
    spec = importlib.util.spec_from_file_location("fake_contract_zusage", _REPO / "zusage.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


zusage = _load_zusage()

# 与 tests/test_data_contract.py 同款 schema 子集（render_* 实际读取的表与列）
SCHEMA = """
create table session (id text primary key, title text, parent_id text, time_created integer,
  summary_additions integer, summary_deletions integer, summary_files integer,
  project_id text, directory text);
create table model_usage (id text primary key, session_id text, turn_id text, query_source text,
  agent text, provider_id text, model_id text, status text, started_at integer, first_token_at integer,
  completed_at integer, duration_ms integer, time_to_first_token_ms integer, input_tokens integer,
  output_tokens integer, reasoning_tokens integer, cache_read_input_tokens integer,
  cache_creation_input_tokens integer, computed_total_tokens integer, tool_call_count integer,
  retry_count integer, context_exceeded integer);
"""


def fake_row(rid="req-1", session_id="sess-fake", turn_id="turn1", query_source="main_turn",
             model="GLM-5.3-FlashX", status="completed", started_at=1_000_000,
             first_token_at=1_000_200, completed_at=1_001_000, output_tokens=100,
             input_tokens=10, reasoning_tokens=0, cache_read_tokens=0,
             provider="account:test"):
    """22 列合成 model_usage 行（列序与 tests/test_data_contract.py 同款）。"""
    duration_ms = (completed_at - started_at) if started_at is not None else None
    ttft_ms = (completed_at - first_token_at) if first_token_at else None
    return (rid, session_id, turn_id, query_source, "", provider, model, status, started_at,
            first_token_at, completed_at, duration_ms, ttft_ms, input_tokens, output_tokens,
            reasoning_tokens, cache_read_tokens, 0, output_tokens + (input_tokens or 0),
            0, 0, 0)


class FakeContractReader:
    """内存库 reader 工厂：调用即打开带 schema 与种子行的 sqlite 连接
    （_HostConn 同款工厂，连接可被 host_of/渲染层当普通只读连接消费）。"""

    def __init__(self, rows=()):
        self._rows = list(rows)

    def __call__(self):
        con = sqlite3.connect(":memory:", timeout=3, factory=zusage._HostConn)
        con.row_factory = sqlite3.Row
        con.executescript(SCHEMA)
        con.execute("insert into session (id, title) values ('sess-fake', 'fake-contract 会话')")
        for row in self._rows:
            con.execute(
                "insert into model_usage values (" + ",".join("?" * 22) + ")", row)
        return con


def register(reader=None):
    """把 fake-contract 注册进当前进程的 zusage 注册表（测试注入；返回 host id）。
    生产内置表不含此条目——注册只发生在显式调用本函数的测试进程里。

    **警告**：本模块自带一份私有 zusage 加载（模块名 fake_contract_zusage），
    register() 只作用于**本模块那份**的注册表。同一测试进程里若还 importlib 直载了
    另一份 zusage，两份 `_ADAPTERS` 互不相通——请对准目标模块直接调
    `目标模块.registry_register(FAKE_HOST_ID, FakeContractReader(...))`。"""
    return zusage.registry_register(FAKE_HOST_ID, reader or FakeContractReader())


if __name__ == "__main__":
    # 直跑自检：注册 → open_registered → 真实渲染函数消费内存库
    reader = FakeContractReader(rows=[fake_row()])
    host = register(reader)
    con = zusage.open_registered(host)
    assert getattr(con, "zusage_host", None) == FAKE_HOST_ID
    text = zusage.render_current(con)
    con.close()
    # render_current 不含模型名；以合成数字（output 100 / 合计 110）与合成标题断言真实消费
    assert "output 100" in text and "110" in text, text
    assert "fake-contract 会话" in text, text
    print("fake_contract_reader ok:", host)
