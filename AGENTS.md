# zcode-token-usage-statusbar

ZCode 桌面插件：状态条显示速度、token、上下文、额度与 Git；纯 Python 标准库、原生 JS、Electron CommonJS（非 npm）。

- 日常只跑定向单测＋`python3 -B scripts/check_all.py --quick`（或 `--dev`，码 0/5 即止步禁升全量，码 5 非通过；提交/合并前不跑 `--gate`；发版才跑 `--full --fresh`，红灯 `--rerun-failed`）。失败先修根因，修不了如实说明。
- 改运行链代码（纯文档/测试/素材除外）同轮按 `docs/rules/install-release.md` §8 部署验热更；交付逐文件区分「仓库／插件副本已同步」「运行目录已部署」「热重载已验证」「冷文件待重启」。主进程改动写进 `domain-<组>.cjs`：`python3 -B scripts/deploy_hot.py --reason <原因>` 整组部署取同 PID 证据免重启；仅 `inject-main.cjs`、`main-supervisor.cjs` 等冷文件报「待完全重启」。
- 不提交、不推送、不触发或等远端 CI、不重启宿主、不操作运行中窗口（只读取证除外），除非用户明确要求。
- 多会话并行仓库：开工先建独立 worktree，不还原他人改动。
