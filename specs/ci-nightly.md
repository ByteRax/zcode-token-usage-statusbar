# CI 测试定时运行

- `Tests` 和 `Fastfetch Native & Consistency` 每天 UTC 20:00（北京时间次日 04:00）运行，也可手动触发；PR 和推送不自动触发这两项测试。
- 定时运行使用默认分支，保留现有跨平台矩阵与检查；Fastfetch 的定时和手动运行均执行全部原生平台检查。
- 定时任务可能因 GitHub 调度与 runner 容量延迟，不能保证准点启动。测试不再为每个 PR 提供自动状态检查；Scorecard 安全扫描的触发方式不变。
- 验收：两项工作流只有 `schedule` 和 `workflow_dispatch` 触发，cron 为 `0 20 * * *`；Fastfetch 的原生任务依赖快速检查成功后执行，四个平台仍在矩阵中。
