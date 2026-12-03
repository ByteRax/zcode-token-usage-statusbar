# 让 ZCode 自己安装维护技能（zcode-statusbar-install）

`zcode-statusbar-install` 是一个**用户级全局技能**（安装到
`~/.zcode/skills/zcode-statusbar-install/`，Windows 为
`%USERPROFILE%\.zcode\skills\…`），教 ZCode 按本项目官方契约安装、更新、修复、
诊断或卸载用量状态栏插件。它与 `zcode-token-usage` 技能分工不同：一个管安装维护，
一个管用量查询；同名安装两份（全局 + 插件内）会互相遮蔽，因此技能只走独立资产，
不进插件 ZIP。

This is a user-level global skill that lets ZCode install, update, repair, diagnose
or uninstall the statusbar plugin following the project's documented installer
contract.

## 已有本地开发包或 Release 资产时的安装

1. 从正式 Release 或可信渠道取得 `zcode-statusbar-install-skill.zip`、`skill/bootstrap/skill-bootstrap.py`
   与 `zcode-statusbar-install-skill.manifest.json`（或在仓库根目录运行
   `python3 scripts/build_skill_asset.py` 构建到 `dist/`），核对 manifest 中的
   `assets.skill.sha256`（清单文件只能证明完整性，不能独立证明发布者身份）。
2. 使用宿主自带的 `zcode-python`（ZCode 3.19.0+，预装工具就绪时）或有效的 Python 3.8+
   （以下命令以仓库根目录与默认构建目录 `dist/` 为例；若在单独下载的资产目录执行，
   请把脚本与压缩包路径替换为实际文件路径；Windows 可将 `python3` 换成 `python` 或 `zcode-python`）：
   ```
   python3 -I skill/bootstrap/skill-bootstrap.py dist/zcode-statusbar-install-skill.zip --sha256 <trusted-64-hex>          # 只校验
   python3 -I skill/bootstrap/skill-bootstrap.py dist/zcode-statusbar-install-skill.zip --sha256 <trusted-64-hex> --apply  # 安装
   ```
   安装到 `~/.zcode/skills/zcode-statusbar-install/`；升级必须显式 `--update`
   （同内容幂等、拒绝降级与同版本覆盖、拒绝符号链接与白名单外文件/目录）。
3. 确认 `zcode-statusbar-install/SKILL.md` 存在后**开新会话**，用宿主 CLI 核对可发现性
   （宿主没有独立 `zcode` 命令，调用方式与技能安装文档一致）：
   ```
   ELECTRON_RUN_AS_NODE=1 "<ZCode 可执行文件>" "<安装目录>/resources/glm/zcode.cjs" \
     skills list --cwd <绝对工作目录> --json
   ```
4. 已装有其它同名来源的技能时**不要盲删**：先以上一条命令核对来源，再人工决定。
   恢复旧版本只手动核对其备份目录；不要删其它技能或锁文件。

With a trusted local package: verify the SHA-256, run the bootstrap helper
(dry-run first, then `--apply`; updates need explicit `--update`), confirm
`SKILL.md` exists, then verify discoverability in a NEW session via
`skills list --cwd <absolute path> --json`.

## 正式网络 bootstrap 规则

- 资产三件套：`zcode-statusbar-install-skill.zip`、`skill-bootstrap.py` 与
  `zcode-statusbar-install-skill.manifest.json`（版本、SHA256、字节数、条目清单）。
  由 `scripts/build_skill_asset.py` 从 `skill/zcode-statusbar-install/` 构建，产物不入库。
- 代理侧网络 bootstrap 只走：可信仓库 Release API 定位明确 tag/asset → 校验下载域与
  repo 路径 → 下载到临时目录 → 固定版本 → 校验实测 SHA256 → 运行已审核的
  bootstrap helper（同版本校验）→ 默认先 dry-run。禁止 `curl|bash`、远程 eval、
  无条件 `Expand-Archive`；GitHub 网络失败时技能包不得自动切换不明镜像（插件
  市场的 GitCode 回退由技能内部按契约执行）。
- 无论哪条路径：**不自动重启、不提权、不直接改 app.asar、不跳过错误**；插件安装/
  升级始终按 `zcode-statusbar-install` 技能指引与 `overlay_install.py install`
  的结果优先级执行（失败/待收尾 > 重启提醒 > 已注入 > 已加载验证）。

Agent side network bootstrap must pin tag, verify domain and digest, and default to
dry-run; never curl-bash, never auto-restart, never bypass the documented installer
result priority.

## 边界与隐私

- 本技能只写自己的技能目录；不写其它技能、不删用户数据、不读凭据/会话正文/全量日志。
- README 安装文案围绕 `zcode-statusbar-install` 技能组织（由 `tests/test_install_prompt_contract.py`
  核对中英文一致性、SHA256 校验指引与禁止自动重启/跳过错误契约）。
- 卸载本技能 = 删除 `~/.zcode/skills/zcode-statusbar-install/` 这一个已核验目录；
  与插件卸载（`/uninstall-overlay` + 原生卸载 + `.plugin-overlay-optout` 豁免）互不影响。

Boundaries: the skill writes only its own directory, never touches credentials or
conversation data; the README skill-install prompt and its contract tests stay
consistent; uninstalling the skill is independent from uninstalling the plugin.
