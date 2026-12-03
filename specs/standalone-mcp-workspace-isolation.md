# 独立安装 MCP 的工作区级共享

## 范围与规则

- 背景：宿主给每个 stdio MCP 连接默认 `session` 隔离，每个常驻会话各拉起一份 `usage_mcp.py`（issue #486 去掉了 node 中转，但份数仍随会话数增长）。用户级 `mcp.servers` 条目可以声明 `isolation: "workspace"`：宿主连接池改按工作区取键，同一工作区的会话共用一份连接与进程（宿主内置 `node_repl` 即此形态）。
- 范围边界：只覆盖独立安装链。插件渠道的 `.mcp.json` 写了 `isolation` 也不生效——宿主只认官方市场插件的声明，第三方插件的该字段被丢弃，保持会话隔离。
- 产品规则：独立安装器注册的 MCP 条目在宿主支持时声明 `isolation: "workspace"`；宿主不支持或版本读不到时不声明，优先保住 MCP 可用。
- 状态所有者：`install.py` 的 `register_mcp()`（条目形状）与宿主版本门；`overlay_install.py` 的 `LEGACY_MCP_ENTRY_KEYS`（插件渠道清理独立安装遗留注册时认领的键集合）。
- 接口契约：
  - 注册条目为 `{"command": <解释器>, "args": [<usage_mcp.py 绝对路径>]}`，宿主支持时追加 `"isolation": "workspace"`。同名重注册即覆盖为当前形状，旧安装缺 `isolation` 时重跑安装器补上。
  - 版本门读 asar 内 `package.json` 的 `version`，不低于 `3.17.1` 才声明。该版本起宿主配置 schema 才接受 `mcp.servers.*.isolation`；更旧的宿主按 strict 校验处理未知键，带该字段的整条注册会被丢弃。
  - 取不到 asar（未传、文件不存在、归档损坏、版本号不可解析）一律不声明，不抛异常。
  - 共享适用性：`usage_mcp.py` 不保存调用方会话的状态。每次调用自开自关数据库连接，查询范围与数据源宿主由参数传入；主循环单线程，多个会话的请求排队执行。
  - 清理白名单与注册形状同步：插件渠道 SessionStart 的 `dedupe_legacy_mcp()` 只认领键集合为 `command`/`args`/`type`/`enabled`/`isolation` 且指向本工具 `usage_mcp.py` 的条目。注册形状新增键而不更新白名单时，两条渠道并存会让遗留条目不被清理，回到每会话双份进程。
- 不做：由插件 hook 向宿主 `config.json` 写用户级条目来给插件渠道绕过限制。插件渠道本身在清理这类注册，绕过还要另管解释器路径与版本更新。
- 生效方式：独立链写入宿主 `~/.zcode/cli/config.json`，新建会话按新配置连接；插件链的清理逻辑随插件包更新，下次会话启动读新文件。

## 验收

| 场景 | 预期 | 验证 |
| --- | --- | --- |
| 宿主版本不低于下限 | 注册条目带 `isolation: "workspace"`，命令与脚本路径不变 | `tests/test_install_mcp_config.py` |
| 宿主版本低于下限 | 条目不含 `isolation`，MCP 照常注册 | 同上 |
| 取不到 asar 或版本号不可解析 | 不声明 `isolation`，不抛异常 | 同上 |
| 插件渠道遇到带 `isolation` 的遗留注册 | 按本工具条目清理；带其它自定义键的条目仍保留 | `tests/test_legacy_mcp_dedupe.py` |
