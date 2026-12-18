# MiniMax Code 在 SSH 主机和 WSL 中查询用量

在已有的 SSH 终端或 WSL 发行版内运行 `minimax_usage.py`。它使用运行 Python 的这台主机的用户目录和时区，只读查询一个 MiniMax Code 数据库。命令不会登录远端、启动 SSH 或 WSL、挂载目录、调用模型或更改插件设置。

需要 Python 3.8 及以上版本和标准库 `sqlite3`。在仓库根目录或 MiniMax 增强包目录运行，下列三个文件须在同一目录中。

- `minimax_usage.py`
- `usage_stats.py`
- `token_pricing.py`

## 在保存数据的主机上运行

默认读取 `~/.minimax/v2/sqlite/runtime-state.sqlite`，默认范围是 `today`。每次只读一个 profile。命令行入口独立选择数据库，忽略并保留 MCP 的 `ZUSAGE_MINIMAX_DB` 环境变量。

```sh
python3 -B minimax_usage.py --scope today
python3 -B minimax_usage.py --scope days:7
python3 -B minimax_usage.py --scope models:30
python3 -B minimax_usage.py --scope sessions:10
```

## 查询已挂载的 profile

用 `--database` 指向当前系统可见的数据库文件绝对路径。下例假设 Windows 数据盘已挂载到 WSL 的 `/mnt/d`。路径含空格时保留引号。

```sh
python3 -B minimax_usage.py --database '/mnt/d/MiniMax profile/v2/sqlite/runtime-state.sqlite' --scope days:7
```

在 Windows PowerShell 中可以使用盘符路径。

```powershell
python -B minimax_usage.py --database 'D:\MiniMax profile\v2\sqlite\runtime-state.sqlite' --scope today
```

`--database` 仅对本次 CLI 调用生效。相对路径、URI 和 UNC 网络路径会被拒绝。MCP 工具不接受数据库路径。查询通过 SQLite `mode=ro` 和 `query_only` 读取现有库。正在写入的数据库建议在原主机上查询。挂载文件系统需要支持 SQLite 文件锁并能读取同一时刻的 WAL 和共享内存文件。若挂载不支持这些条件，可使用一致的 SQLite 快照。单独复制活跃库的主文件可能遗漏尚未合并的记录。

## 细分范围

`week` 取最近 7 个自然日。`days:N` 和 `models:N` 接受 1 到 365 天，`sessions:N` 接受 1 到 100 个最近会话。`workspace:9` 按数字项目 ID 汇总。`models` 单独使用时统计最近 7 天，加 `--session-id` 时按指定会话统计。

`session`、`current`、`speed`、`dashboard` 和 `insights` 要求提供完整会话 ID。`session:ID` 也可以直接查询一个会话。示例中的 `example-session-id` 需替换为同一 profile 中的实际 ID。

```sh
python3 -B minimax_usage.py --scope session --session-id example-session-id
python3 -B minimax_usage.py --scope dashboard --session-id example-session-id
python3 -B minimax_usage.py --scope insights --session-id example-session-id --range project --days 30 --limit 10
```

`insights` 的 `--range` 可选 `all`、`project`、`session`、`turn`、`previous_turn`，默认为 `all`。`--days` 默认 30。成对指定 `--start-date YYYY-MM-DD` 和 `--end-date YYYY-MM-DD` 时优先使用这两个日期，含首尾最多 365 天。日期边界采用运行命令的系统时区，挂载查询与原主机时区不同时，跨午夜的记录可能分到不同日期。`--search` 检索统计标识和模型名。`--limit` 每页 1 到 50 条记录，将 `next_cursor` 的两个值按顺序传给 `--after TS ID` 可继续翻页。

## 返回结果

命令向标准输出写入一行 JSON。成功时退出码为 `0`，统计结果位于 `data`。数据库缺失、忙锁、结构不适配或查询失败时退出码为 `1`，查看 `error`。参数错误时退出码为 `2`。失败不会创建数据库或改查另一份 profile。可执行 `python3 -B minimax_usage.py --help` 查看选项。

会话和明细查询可能返回会话 ID、轮次 ID、代理及模型名。公开分享前请检查这些标识。输出不含聊天正文、数据库原始 JSON 或登录信息。
