# 维护 / 诊断 / 卸载

## 1. 只读诊断（状态栏或工具栏不显示时优先）

- 若当前会话已加载 `/zusage-doctor`，优先运行 `/zusage-doctor`。
- 若当前会话没有该命令（或刚装好尚未重启），用原生 CLI `plugins list --json` 获取真实 `installPath`，然后直接执行只读体检：
  `"$PY" "$INSTALL_PATH/overlay_install.py" doctor`
- 核对要点：插件是否启用、与当前运行的 ZCode 客户端是否同一实例、注入状态、是否存在 pending 待替换包、是否存在 `.plugin-overlay-optout` 豁免，以及「后台自愈与性能」分组中的 `自愈状态` 与 `自愈监听`（若后台自愈已补回注入，仅需完全退出并重开 ZCode；若为 `pending`，退出 ZCode 后自动收尾；若为 `failed`：写明「退避后会自动重试」的等它自行重试即可，「已停止重试」才是安装目录无写权限或多次失败，再按修复流程处理；`自愈监听` 一行按行内说明原样转述：`[OK]` 且行内写明会自动补注册时不是故障，不需要为此重装（安装已排定或已注入的话下次会话启动就补，还没装状态条的是装上后补）；`[OK]` 但带「属预期」（卸载待收尾、已豁免自动安装、Linux 没有可用的 systemd）照说明转述即可，不会自行补注册；`[WARN]` 则是上次没注册成（附失败原因与建议动作），不保证自行补注册成功：转述建议动作，由用户决定是否运行）。
- **界面卡顿排查**：若用户反馈状态栏加载后界面卡顿，引导打开状态栏 **⚙ 设置 → 通用** 底部点击「武装 10s 性能体检」，关闭设置切回对话操作 10 秒后重开设置点击「复制体检摘要」（自带脱敏，不收集会话正文与路径）。
- **隐私脱敏**：对外汇报或整理 issue 摘要时对用户名路径脱敏；不读取、不上传凭据、Authorization 头、账号密钥、会话正文或全量本地日志。

## 2. 修复与重装（ZCode 官方升级后常见）

- 先执行第 1 节只读体检：若后台自愈监听已自动补回 `app.asar` 注入或已排定 `pending` 待替换包，无需重复重装，直接按实际状态提醒用户完全退出并重开 ZCode 即可。
- 确需重装/修复时，先向用户说明修复会修改桌面端 `app.asar` 并同步系统后台自愈监听，获得明确许可后再动手（用户已明确请求修复时直接继续）。
- 若当前会话可用 `/install-overlay`，可按项目契约执行；否则按 [install.md](install.md) 第 3 步直接运行 `overlay_install.py install`。
- 尊重已有的 pending 收尾监控、锁文件与卸载豁免（`.plugin-overlay-optout`）；需要覆盖豁免时须先征得用户明确同意。普通修复不会删除历史 token 用量数据库。
- **Mac 上点「重启并更新」后 ZCode 还是旧版本**：不是装坏了（issue #928）——旧版本状态条装进 ZCode 时会重新签名 `ZCode.app`，被重签后 ZCode 自带的自动更新过不了更新器校验（日志 `SQRLCodeSignatureErrorDomain`）；**现版本已不重签**，只有被旧版重签过的机器还会遇到。不要为此反复重装插件或运行 `/install-overlay`（无效）。只读确认：体检的「ZCode 自动更新」一行是 `[WARN]`（签名要求已变 cdhash），或 `codesign -dv <ZCode.app>` 含 `Signature=adhoc` 且 `codesign -d -r- <ZCode.app>` 含 `cdhash`。处理：引导用户完全退出 ZCode → 从 [ZCode 官网](https://zcode.z.ai) 下载最新版覆盖安装 → 打开后新建会话让状态条自动装回（再完全退出并重开一次）。

## 3. 更新插件与更新本技能

- **更新插件**：对比当前已安装版本与官方 Release / 市场渠道版本，按原生 CLI 支持的更新/重装路径执行，再跑 `overlay_install.py install`；结束时分别报告「更新前版本」与「更新后版本」，不能只报最新 tag。
- **更新本技能（`zcode-statusbar-install`）**：从 `ByteRax/zcode-token-usage-statusbar` 的官方 Release 获取 `zcode-statusbar-install-skill.zip`、`skill-bootstrap.py` 与 `zcode-statusbar-install-skill.manifest.json`，核对 SHA-256 后使用 `--apply --update` 更新到 `~/.zcode/skills/`（同内容幂等，自动保留旧目录备份，拒绝降级）。

## 4. 彻底卸载（仅在用户明确要求时）

严格按四步顺序执行：
1. 若状态栏当前可见，提醒或引导用户在状态栏 **⚙ 设置** 中关闭自动更新；
2. 对话中执行 `/uninstall-overlay`（或运行 `"$PY" "$INSTALL_PATH/overlay_install.py" remove`，剥离 `app.asar` 注入、注销系统后台自愈监听并写入 `.plugin-overlay-optout` 豁免标记防止自动重注入）；
3. 提醒用户**完全退出并重开 ZCode**（让主进程与悬浮层彻底退出）；
4. 重开后通过 ZCode 原生插件管理器（**设置 → 插件 → 已安装**）卸载 `zcode-token-usage-statusbar`。

不要擅自删除 `app.asar` 备份、用量数据库、全局配置、其它技能或无关插件目录。仅当用户明确要求连同本全局技能一起移除时，才在确认后删除已核验的 `~/.zcode/skills/zcode-statusbar-install/` 目录。

## 锁文件残留（上次安装被中断）

安装进程被硬杀（断电 / 进程被杀）会留下 `~/.zcode/skills/.zcode-statusbar-install.lock`；下次安装会以一行诊断退出并点名词路径。恢复：确认没有并发的安装进程后，手动删除该文件再重试。不要自动删除锁文件，也不要删除 `.*-backup-*` 备份目录（回滚证据按规格手工保留）。
