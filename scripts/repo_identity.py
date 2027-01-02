#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""GitHub 仓库身份的单点构建期常量（R2 改名工程 A01 引入）。

只承载「仓库全名」这一个可变事实：仓库改名日（ByteRax/zcode-token-usage-statusbar
→ ByteRax/RaxBox，ID 不变）只翻转本文件 GITHUB_REPOSITORY 一处，随后由
scripts/check_brand_identity.py 全树校验旧名残留。两个同提交必须手工同步翻转的
独立点是 skill/bootstrap/skill-bootstrap.py 的 REPO=（最终用户机器上的 standalone
引导器，按设计不 import 仓内模块）与 skill/zcode-statusbar-install/references/
release.json 的 repository 字段（数据文件）；三者由该检查器交叉锁定。

边界：
- 可信写入目的地永远以 release_tool.py --repo 显式参数为准，本文件与任何可编辑
  配置都不得决定上传/发布目标；这里只喂构建期产物（油猴 @downloadURL/@updateURL、
  skill 资产 manifest 的 repository）。
- 插件技术身份全部冻结、不经此文件（PLUGIN/PLUGIN_ID/zusage-marketplace/资产名/
  ZUSAGE_*/UA/事务哨兵等，见 docs/brand-rename-runbook.md §0 与 §2 ①类）。
- 发布器材纪律：本文件被 scripts/build_mobile_userscript.py 与
  scripts/build_skill_asset.py 以 with_name 按路径载入，已登记进 release_tool.py
  的 userscript_inputs()/USCRIPT_SOURCES；未提交的本文件字节会被发布 preflight 拦下。
- 本模块不含网络、不改任何文件；Python 3.8+，零依赖。
"""

GITHUB_REPOSITORY = "ByteRax/zcode-token-usage-statusbar"

# 构建期拼出的发布资产基址；与 build_mobile_userscript.ASSET_BASE 同源。
RELEASES_LATEST_BASE = "https://github.com/" + GITHUB_REPOSITORY + "/releases/latest/download/"
