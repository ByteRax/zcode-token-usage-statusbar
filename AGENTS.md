# zcode-token-usage-statusbar

ZCode 桌面插件：在状态条上显示模型速度、token 用量、上下文占比、套餐额度与 Git 状态。技术栈是 Python 标准库、原生 JavaScript、Electron 主进程 CommonJS，不是 npm 前端工程。

- 改完跑 `python3 -B scripts/check_all.py --dev`（收口 `--gate`、发版 `--full --fresh`、红灯 `--rerun-failed`）。红灯先修根因再宣布完成；修不了如实说明。
- 改了运行链代码时（只改文档、测试或宣传素材不算），同一轮内按 `docs/rules/install-release.md` §8 部署并验证热重载；交付时逐文件区分「仓库／插件副本已同步」「运行目录已部署」「热重载已验证」「冷文件待重启」。主进程业务改动写进 `domain-<组>.cjs`：`python3 -B scripts/deploy_hot.py --reason <原因>` 整组部署并取同 PID 证据，不用重启；只有 `inject-main.cjs`、`main-supervisor.cjs` 这类冷文件才报「待完全重启」。
- 不提交、不推送、不重启宿主、不操作正在运行的应用窗口（只读取证除外），除非用户明确要求。
- 本仓库常被多个会话并行使用：开工先建自己的 worktree，不还原不是自己做的改动。
