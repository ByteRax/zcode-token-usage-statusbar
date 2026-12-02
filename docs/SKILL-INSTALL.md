# 让 ZCode 自己安装维护技能（zcode-statusbar-install）

> **发布状态：待发布（pending-release）。** 本文描述的 `releases/latest/download/…`
> 下载地址是**发布后形态**；在独立资产真正随正式 Release 上传并回读校验之前，
> 这些链接不可用，README 也只会以「待发布」标识提及，不作为推荐安装方式。

`zcode-statusbar-install` 是一个**用户级全局技能**（安装到
`~/.zcode/skills/zcode-statusbar-install/`，Windows 为
`%USERPROFILE%\.zcode\skills\…`），教 ZCode 按本项目官方契约安装、更新、修复、
诊断或卸载用量状态栏插件。它与 `zcode-token-usage` 技能分工不同：一个管安装维护，
一个管用量查询；同名安装两份（全局 + 插件内）会互相遮蔽，因此技能只走独立资产，
不进插件 ZIP。

This is a user-level global skill that lets ZCode install, update, repair, diagnose
or uninstall the statusbar plugin following the project's documented installer
contract. All download URLs in this document are **post-release shapes** and become
usable only after the standalone assets are published with a real release.

## 已有本地开发包时的安装（当前可用路径）

1. 从可信渠道取得 `zcode-statusbar-install-skill.zip`、`skill/bootstrap/skill-bootstrap.py`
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
   （宿主没有独立 `zcode` 命令，调用方式与 README 安装文案一致）：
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

## 正式网络 bootstrap 的发布门禁（资产尚未发布）

- 资产三件套：`zcode-statusbar-install-skill.zip`、`skill-bootstrap.py` 与
  `zcode-statusbar-install-skill.manifest.json`（版本、SHA256、字节数、条目清单，
  `status:"pending-release"`）。由 `scripts/build_skill_asset.py` 从
  `skill/zcode-statusbar-install/` 构建，产物不入库。
- 发布步骤（发版流程内执行，本轮未授权、未执行）：在正式 Release 打 tag 后，把三份
  资产作为 Release 资产上传（计划中的扩展点：`release_tool.py publish` 的 uploads
  列表目前只含插件 ZIP、清单与两份油猴脚本；收编 skill 资产属于将来一次显式改动，
  需要同步 GitCode 镜像的 uploads 与回读字节比对），随后实测下载链接、
  `skills list` 发现与首装流程，通过后才在 README 展示短提示词。
- 代理侧网络 bootstrap 只走：可信仓库 Release API 定位明确 tag/asset → 校验下载域与
  repo 路径 → 下载到临时目录 → 固定版本 → 校验实测 SHA256 → 运行已审核的
  bootstrap helper（同版本校验）→ 默认先 dry-run。禁止 `curl|bash`、远程 eval、
  无条件 `Expand-Archive`；GitHub 网络失败时技能包不得自动切换不明镜像（现有插件
  市场的 GitCode 回退只属于原安装流程）。
- 无论哪条路径：**不自动重启、不提权、不直接改 app.asar、不跳过错误**；插件安装/
  升级始终按 README 三步契约与 `overlay_install.py install` 的结果优先级执行
  （失败/待收尾 > 重启提醒 > 已注入 > 已加载验证）。

Release gates before advertising anything: assets are uploaded with a real release,
download URLs are smoke-tested, skill discovery and first install are verified, and
only then does the README short prompt switch from "pending" to recommended. Agent
side network bootstrap must pin tag, verify domain and digest, and default to
dry-run; never curl-bash, never auto-restart, never bypass the documented installer
result priority.

## 边界与隐私

- 本技能只写自己的技能目录；不写其它技能、不删用户数据、不读凭据/会话正文/全量日志。
- README 原三步安装文案保持不变（`tests/test_install_prompt_contract.py` 的唯一
  `plugins marketplace add` text block 门禁与中文两份逐字相同门禁不削弱）；
  新增短提示必须放在独立 code block 且不含该关键字。
- 卸载本技能 = 删除 `~/.zcode/skills/zcode-statusbar-install/` 这一个已核验目录；
  与插件卸载（`/uninstall-overlay` + 原生卸载 + `.plugin-overlay-optout` 豁免）互不影响。

Boundaries: the skill writes only its own directory, never touches credentials or
conversation data; the original three-step README prompt and its contract tests stay
intact; uninstalling the skill is independent from uninstalling the plugin.
