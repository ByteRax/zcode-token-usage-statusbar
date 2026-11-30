# 项目累计字段降级与孤儿项目（issue #547）

状态：已实现。

## 背景

状态条「项目累计」格的快照字段由 `zusage._project_usage` 为池内每个本地会话行注入，属可选增强字段
（缺省时该行不渲染项目格）。1.5.27 在「项目下没有主会话、只剩子代理会话」的孤儿项目上返回 `None`
后继续进入 `_project_light(None)`，抛 `TypeError: 'NoneType' object is not iterable`；该异常逃出
快照项目注入的 `except sqlite3.Error`，使 `snapshot()` 整体失败，`serve`/`json` 只回 `{"error": …}`。
主进程收到错误载荷后不推送 `__zusageUpdate`，状态条除实时速度（renderer 桥，不依赖快照）外全部为 0。
issue #547 的 macOS/Windows 报告与终端 `serve` 输出均命中此异常。

## 契约

- `_project_usage(con, sid, with_models)`：
  - 会话不存在、`project_id` 为空 → `None`（既有口径）。
  - 项目下没有可参与聚合的主会话（例如子代理的 `project_id` 与父会话不同、父会话不在该项目；
    主会话已删或尚未落库；或目录锚点过滤后为空）→ `None`，不得抛异常；`with_models` 两个分支同判。
  - 返回 `None` 时渲染端按「行无 `project` 键」降级，不渲染项目格。
- 快照项目注入：捕获面与 `_all_projects_usage_safe` 同款 7 项元组
  （`sqlite3.Error`/`TypeError`/`ValueError`/`KeyError`/`IndexError`/`OverflowError`/`AttributeError`，
  `_worktree_facts_safe` 另含 `OSError`）；单行失败只丢该行 `project`，绝不拖垮整帧快照。
- `_cached_project` 允许缓存 `None`（2s TTL/水位续用）；命中缓存返回 `None` 时出口仍按上一条处理。

## 验收

- `tests/test_project_usage.py::test_orphan_subagent_only_project_returns_none`（内存库路径）
- `tests/test_project_usage.py::test_file_db_orphan_project_returns_none`（文件库缓存路径）
- `tests/test_project_usage.py::test_snapshot_survives_orphan_subagent_project`（端到端：孤儿行
  必须是轻量行——池内 4 个主会话把它推到 `full_n` 之后——帧照常返回，孤儿行无 `project`）
- 真库复现：孤儿行存在时 `python zusage.py json '{"sids":[…]}'` 返回合法快照（`session`/`today` 非零）。
