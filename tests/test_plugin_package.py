# -*- coding: utf-8 -*-
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
PLUGIN = ROOT / "plugins" / "zcode-token-usage-statusbar"


class PluginPackageTests(unittest.TestCase):
    def test_manifest_identity_version_and_resources_agree(self):
        manifest = json.loads((PLUGIN / ".zcode-plugin" / "plugin.json").read_text(encoding="utf-8"))
        compatibility = json.loads((PLUGIN / ".claude-plugin" / "plugin.json").read_text(encoding="utf-8"))
        marketplace = json.loads((ROOT / "marketplace.json").read_text(encoding="utf-8"))
        entry = next(p for p in marketplace["plugins"] if p["name"] == manifest["name"])
        self.assertEqual(manifest, compatibility)
        self.assertEqual(manifest["name"], PLUGIN.name)
        self.assertEqual(manifest["version"], entry["version"])
        self.assertEqual((ROOT / entry["source"]).resolve(), PLUGIN)
        for component in ("commands", "skills"):
            self.assertTrue((PLUGIN / manifest[component]).is_dir())
        self.assertTrue((PLUGIN / ".mcp.json").is_file())
        self.assertTrue((PLUGIN / "hooks" / "hooks.json").is_file())
        self.assertTrue((PLUGIN / "restart_notice.py").is_file())

    def test_default_update_setting_and_bilingual_panel_copy_agree(self):
        config = json.loads((ROOT / "config.example.json").read_text(encoding="utf-8"))
        self.assertIs(config["plugin_auto_update"], True)
        self.assertNotIn("plugin_auto_install_overlay", config)   # v172：自动安装恒开，开关已移除
        # 模板不可原样执行：python_path 是占位路径，remote.ssh 是带中文的占位目标
        self.assertFalse(Path(config["python_path"]).expanduser().exists(), "模板里的 python_path 是占位，不能指向真实解释器")
        self.assertNotRegex(config["remote"]["ssh"], r"(?a)^ssh\s+[\w.-]+@[\w.-]+$")
        # 模板不可原样执行：python_path 是占位路径，remote.ssh 是带中文的占位目标
        self.assertFalse(Path(config["python_path"]).expanduser().exists(), "模板里的 python_path 是占位，不能指向真实解释器")
        self.assertNotRegex(config["remote"]["ssh"], r"(?a)^ssh\s+[\w.-]+@[\w.-]+$")
        overlay = (ROOT / "overlay.js").read_text(encoding="utf-8")
        self.assertIn("每 1 小时检查并安装新版，默认开启", overlay)
        self.assertIn("Check and install every hour; on by default", overlay)
        self.assertNotIn("每 24 小时检查", overlay)
        self.assertNotIn("Check and install every 24 hours", overlay)
        self.assertIn("更新器变更需完全退出并重开 ZCode 后生效", overlay)
        self.assertIn("Updater changes take effect after fully quitting and reopening ZCode", overlay)
        self.assertIn("cb.disabled = !active;", overlay)
        self.assertIn("stable GitHub Release (validated ZIP and SHA256)", overlay)
        self.assertIn("stable GitCode Release (validated ZIP and SHA256)", overlay)
        # v95：来源前缀与渠道名分开本地化，新增仓库源码（market 渠道）分支
        self.assertIn('L("更新来源：", "Update source: ")', overlay)
        self.assertIn('L("本地目录市场", "local directory marketplace")', overlay)
        self.assertIn("GitHub repository source (updated directly by the plugin manager)", overlay)
        self.assertIn("GitCode repository source (updated directly by the plugin manager)", overlay)
        self.assertNotIn("zu-update-fallback", overlay)
        self.assertIn("Release version:", overlay)
        self.assertIn("Turning automatic updates off stops future installs; an install already started will finish", overlay)

    def test_updater_is_packaged_and_runtime_sync_never_includes_config(self):
        spec = importlib.util.spec_from_file_location("plugin_installer_package_test", PLUGIN / "overlay_install.py")
        installer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(installer)
        self.assertIn("plugin-updater.cjs", installer.RUNTIME_FILES)
        self.assertIn("runtime_lock.py", installer.RUNTIME_FILES)
        self.assertNotIn("config.json", installer.RUNTIME_FILES)
        self.assertNotIn("plugin-update.json", installer.RUNTIME_FILES)
        for name in ("inject-main.cjs", "plugin-updater.cjs", "plugin-release.cjs", "plugin-storage.cjs", "quota-client.cjs", "model-puller.cjs", "release_unpack.py", "runtime_lock.py", "usage_stats.py", "turn-stats.js", "overlay.js"):
            self.assertIn(name, installer.RUNTIME_FILES)
            self.assertEqual((ROOT / name).read_bytes(), (PLUGIN / name).read_bytes())

    def test_runtime_files_cover_inject_main_relative_requires(self):
        spec = importlib.util.spec_from_file_location("plugin_installer_package_test", PLUGIN / "overlay_install.py")
        installer = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(installer)
        install_spec = importlib.util.spec_from_file_location("standalone_installer_package_test", ROOT / "install.py")
        standalone = importlib.util.module_from_spec(install_spec)
        install_spec.loader.exec_module(standalone)
        self.assertTrue(re.findall(r"require\(['\"]\./", (ROOT / "inject-main.cjs").read_text(encoding="utf-8")))
        # 注入行指向运行时目录：inject-main.cjs 及其已登记模块的相对 require 依赖（含传递）
        # 必须全数在两份运行清单里，缺一个就是运行目录缺文件、主进程静默加载失败（issue #127）
        for runtime_files, label in ((installer.RUNTIME_FILES, "overlay_install.py"), (standalone.RUNTIME_FILES, "install.py")):
            missing = set()
            for name in ("inject-main.cjs",) + tuple(f for f in runtime_files if f.endswith(".cjs")):
                text = (ROOT / name).read_text(encoding="utf-8")
                missing.update(dep for dep in re.findall(r"require\(['\"]\./([^'\"]+)['\"]\)", text)
                               if dep not in runtime_files)
            self.assertEqual(sorted(missing), [], label)

    def test_main_domain_files_are_registered_everywhere(self):
        # 主进程业务域（inject-main.cjs 的 MAIN_DOMAINS）不经 require 加载，而是监督核按 ready 清单编译：
        # 域文件与监督核必须在重启契约（LOADER_TRACKED）、分发清单（FILES）与重启标记清单（COLD_FILES）里，
        # 插件副本逐字节一致，且不得同时进旧式热换清单 HOT_MAIN_MODULES（两套机制各加载一份会双注册）
        text = (ROOT / "inject-main.cjs").read_text(encoding="utf-8")
        block = re.search(r"const MAIN_DOMAINS = \[(.*?)\n\];", text, re.S)
        self.assertTrue(block, "找不到 MAIN_DOMAINS 登记")
        domain_files = sorted(set(re.findall(r'"((?:domain-[a-z0-9-]+)\.cjs)"', block.group(1))))
        self.assertTrue(domain_files, "MAIN_DOMAINS 里没有域文件")
        tracked = re.search(r"const LOADER_TRACKED = \[([^\]]*)\]", text).group(1)
        hot = re.search(r"HOT_MAIN_MODULES\s*=\s*\[([^\]]*)\]", text).group(1)
        self.assertIn('require("./main-supervisor.cjs")', text)
        spec = importlib.util.spec_from_file_location("plugin_domain_registry_test", ROOT / "sync_plugin.py")
        sync_mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(sync_mod)
        for name in domain_files + ["main-supervisor.cjs"]:
            self.assertIn('"%s"' % name, tracked, "不在 LOADER_TRACKED：" + name)
            self.assertNotIn('"%s"' % name, hot, "不得进旧式热换清单：" + name)
            self.assertIn(name, sync_mod.FILES)
            self.assertIn(name, sync_mod.COLD_FILES)
            self.assertEqual((ROOT / name).read_bytes(), (PLUGIN / name).read_bytes(), name)
        for runtime_files in (sync_mod.STANDALONE_RUNTIME_FILES, sync_mod.PLUGIN_RUNTIME_FILES):
            for name in domain_files + ["main-supervisor.cjs"]:
                self.assertIn(name, runtime_files)

    def test_standalone_runtime_files_cover_finalize_toolchain(self):
        # issue #163：待替换包的手动收尾命令（install --finalize）只依赖运行目录内的
        # 这套脚本；独立安装链的运行清单缺任一个，clone 被删/移动后失败提示里的命令
        # 就再也无法执行，pending 永久搁浅、状态条永不出现。插件链（overlay_install）
        # 早已同款在列，独立链不得再回退。
        install_spec = importlib.util.spec_from_file_location("standalone_finalize_toolchain_test", ROOT / "install.py")
        standalone = importlib.util.module_from_spec(install_spec)
        install_spec.loader.exec_module(standalone)
        for name in ("patch_install.py", "install_monitor.py", "runtime_lock.py"):
            self.assertIn(name, standalone.RUNTIME_FILES)
            self.assertTrue((ROOT / name).is_file())

    def test_cold_files_literals_agree(self):
        # v172：run_hook 的 cold_files 提醒清单随会话内文字提醒一起移除，只剩 sync_runtime
        # 一处（写 marker 用）；将来若新增提醒清单，须恢复「两处字面量一致」断言
        src = (PLUGIN / "overlay_install.py").read_text(encoding="utf-8")
        literals = re.findall(r"cold_files = \{([^}]+)\}", src)
        self.assertEqual(len(literals), 1, msg="cold_files 字面量应恰一处（sync_runtime 写 marker）；文字提醒清单已随 v172 移除")
        self.assertTrue(literals[0], msg="提取到的 cold_files 字面量为空")

    def test_six_distribution_manifests_agree_with_sync_plugin(self):
        sync_spec = importlib.util.spec_from_file_location("sync_plugin_manifest_test", ROOT / "sync_plugin.py")
        sync_mod = importlib.util.module_from_spec(sync_spec)
        sync_spec.loader.exec_module(sync_mod)
        self.assertEqual(sync_mod.check_manifests(ROOT), [])

    def test_community_files_are_in_every_distribution_manifest(self):
        """T059：社区讨论的每个文件都要进全部分发清单——源码树（sync_plugin.FILES）、发行包
        （release_tool／release_unpack）与两份插件清单的 packageLayout；少一处就会出现「仓库有、发行没有」。"""
        community = ["community-preferences.cjs", "community-github.cjs", "community-participation.cjs", "community-upload.cjs", "community-local.cjs", "community-oauth.cjs", "community-auth.cjs",
                     "community-cache.cjs", "community-write.cjs", "extension-community.cjs",
                     "extension-view-community.js"]
        sync_spec = importlib.util.spec_from_file_location("sync_plugin_community_manifest_test", ROOT / "sync_plugin.py")
        sync_mod = importlib.util.module_from_spec(sync_spec)
        sync_spec.loader.exec_module(sync_mod)
        rt_spec = importlib.util.spec_from_file_location("release_tool_community_manifest_test", ROOT / "release_tool.py")
        rt = importlib.util.module_from_spec(rt_spec)
        rt_spec.loader.exec_module(rt)
        ru_spec = importlib.util.spec_from_file_location("release_unpack_community_manifest_test", ROOT / "release_unpack.py")
        ru = importlib.util.module_from_spec(ru_spec)
        ru_spec.loader.exec_module(ru)
        # 插件目录独有文件（仓库根没有副本）：裸名在发行源清单里，带 plugins/ 前缀的名在发行包清单里
        for name in community:
            with self.subTest(name=name):
                self.assertIn(name, sync_mod.RELEASE_PLUGIN_FILES)
                self.assertIn(name, rt.SOURCES)
                self.assertIn(name, ru.PLUGIN_FILES)
                zipped = "plugins/zcode-token-usage-statusbar/" + name
                self.assertIn(zipped, sync_mod.RELEASE_ZIP_FILES)
                self.assertIn(zipped, rt.NAMES)
                self.assertIn(zipped, ru.ALLOWED_FILES)
                for rel in (".zcode-plugin/plugin.json", ".claude-plugin/plugin.json"):
                    manifest = json.loads((PLUGIN / rel).read_text(encoding="utf-8"))
                    self.assertIn(zipped, (manifest.get("packageLayout") or {}).get("files"), rel)
        # 两个插件清单逐字节相同（镜像）
        self.assertEqual((PLUGIN / ".zcode-plugin/plugin.json").read_bytes(),
                         (PLUGIN / ".claude-plugin/plugin.json").read_bytes())
        # 源码与发行产物一致：发行包里的视图产物必须等于当前分片拼接结果
        build_spec = importlib.util.spec_from_file_location("build_community_view_manifest_test", ROOT / "scripts" / "build_community_view.py")
        build_mod = importlib.util.module_from_spec(build_spec)
        build_spec.loader.exec_module(build_mod)
        self.assertEqual(build_mod.assemble_bytes(ROOT)[0], (PLUGIN / "extension-view-community.js").read_bytes())

    def test_modular_overlay_sources_assemble_byte_identically(self):
        build_spec = importlib.util.spec_from_file_location("build_overlay_test", ROOT / "scripts" / "build_overlay.py")
        build_mod = importlib.util.module_from_spec(build_spec)
        build_spec.loader.exec_module(build_mod)
        assembled, parts = build_mod.assemble_bytes(ROOT / "src" / "overlay")
        # v384 增至 19；徽标线增至 20（11-model-peak-factor-badge）；v486 增 05-project-open-folder 至 21；
        # 资源中心批增至 31（05-perf-observe/patch-registry/patches + 05-resmon-registry/report/settings/
        # store/tooltip/topbar/zz-boot 共 10 个进程级分片）；
        # v509 设计系统底座增至 32（00-design-tokens 图标工厂分片）；v510 项目图标批增至 36
        # （05-project-icons-{glyph,registry,store,ui}）；
        # v512 任务侧栏「后台运行中」标识增至 37（05-task-background-running）；
        # v513 设计系统 Phase 2 增至 39（00-ui-b-primitives 浮层原语、00-ui-c-formatters 格式化纯函数层）；
        # v514 套餐额度消耗明细增至 41（05-quota-detail-core / 05-quota-detail-dialog）
        # v521 会话上下文批增至 43（05-enhance-context-{collect,core}「会话上下文」）
        # 平滑打字光标增至 44（05-z-smooth-caret.js）
        # 46 = 45 + 05-pixel-mascot.js
        # 47 = 46 + 05-usage-detail-core.js（usage-detail-query.md（git 历史） §1.2，Issue #574 P3）
        # 48 = 47 + 05-usage-detail-dialog.js（统计详情中心纯逻辑层与弹框门面）
        # 49 = 48 + 05-usage-detail-export.js（统计详情导出纯逻辑，Issue #574 P4.4）
        # 51 = 49 + 账号管家两个分片（05-account-hub-capsule 顶栏胶囊、09-account-hub-settings ⚙ 数据与统计分区）
        # 55 = 51 + 宠物素材库三个分片（05-pet-client/05-pet-library-ui/05-pet-sprite） + 05-resmon-fastfetch.js（Fastfetch 传感器卡）
        # 56 = 55 + 05-sidebar-archive-button.js（侧栏「归档管理」快捷按钮）
        # 57 = 56 + 05-project-running-spinner.js（项目行「运行中」转圈）
        # 58 = 57 + 05-pet-config-core.js（智能伙伴 3.0 行为配置渲染端纯核心）
        # 61 = 58 + 智能伙伴 3.0 额度三片（05-pet-quota-core / 05-pet-quota-runtime / 05-pet-notify-ui）
        # 62 = 61 + 05-pet-physics-core.js（智能伙伴 3.0 统一物理层纯核心）
        # 64 = 62 + 05-pet-behavior-core.js / 05-pet-behavior-runtime.js（智能伙伴 3.0 行为状态机纯逻辑与渲染端门面，
        # smart-pet-behavior.md（git 历史））
        # 66 = 64 + 宠物三 Tab 两个分片（05-pet-center-ui 三 Tab 设置中心、05-pet-menu-ui 右键菜单组件）
        # 68 = 66 + 05-pet-anim-core.js / 05-pet-anim-runtime.js（智能伙伴 3.0 动画能力核与扩展运行时）
        # 72 = 68 + 05-pet-env-core.js / 05-pet-env-ui.js / 05-pet-chat-core.js / 05-pet-chat-ui.js
        #（智能伙伴 3.0 环境与聊天：天气纯核心与门面、聊天纯核心与浮窗）
        
        # 73 = 72 + 05-quota-auto-resume.js（套餐限额恢复自动续跑）
        # 74 = 73 + 05-chat-error-retry.js（聊天报错自动重试）
        # 75 = 74 + 05-market-settings.js（⚙「市场行情」设置分区）
        # 86 = 75 基线 + 05-usage-chart-{core,view}（#710/v636 图表线）+ 05-event-reducer-{core,wire}（S05，
        # 原 v636 撞号顺延 v644）+ PC4 Beta 九分片（05-pet-{corpus-data,dialogue,semantics,companion-core,
        # companion-runtime,companion-stage,env-fx,ui-companion,lab-ui}；docs/pc4/corpus.json 唯一源经
        # scripts/build_corpus.py 生成双端数据）− P7 删除 V1 行为双分片（05-pet-behavior-{core,runtime}，X14，
        # 替代覆盖 = 05-pet-companion-{core,runtime,stage} 与 overlay-pet-companion-* 测试系列）
        # 87 = 86 + 05-session-assets-menu.js（会话资源中心右键入口，specs/session-assets-invoke.md §3）
        # 88 = 87（fork/main 基线，含 session-assets P2 菜单分片） + 05-contact-support-assets.js（联系与支持弹窗内嵌二维码资产，specs/contact-support.md）
        # 89 = 88 + 05-market-nav.js（左栏「市场行情」入口，渲染端注入 nav-primary-slot-item 之后）
        # 90 = 89 + 05-diag-perf.js（watcher+perf 批，v673 e7ad8a7b 经 fork/main 合入）
        # 92 = 90 + 05-perf-hud-core.js + 05-perf-hud-ui.js（RaxBox Performance 2.0 P1 速度格性能洞察 HUD，v698）
        # 93 = 92 + 05-perf-metrics.js（RaxBox Performance 2.0 P2 engine：指标纯函数 JS 镜像，globalThis.ZUsagePerfMetrics）
        # 94 = 93 + 05-perf-projection-core.js（P2 engine：实时投影 core，globalThis.ZUsagePerfProjection）
        # 95 = 94 + 05-perf-projection-wire.js（P2 engine：实时投影 wire，globalThis.ZUsagePerfProjectionWire；
        #      08 分片 bind 一行按需挂载，无消费者零订阅）
        # 97 = 95 + 05-perf-trace-panel-core.js + 05-perf-trace-panel-ui.js（RaxBox Performance 2.0 P3 固定任务
        #      面板＝执行追踪 trace；入口挂 HUD pin 语义，globalThis.ZUsagePerfTracePanel）
        # 断言侧计数再加 1 = 00-ui-d-composer-status.js（issue 903：状态条并入宿主原生状态胶囊行，v779）；
        # 95 = 94 + 05-quota-model-usage-tip.js（额度周期消费联动浮层：外层 IIFE 内、06 之前）
        # 104 = 114 − 19 + 9（主题按需下载架构，specs/theme-on-demand.md §3.4）：19 个旧主题分片里
        #      14 个随雪场景迁入 src/theme-pack/snowtale 主题包（含 native 与宿主几何网关 gate——网关归包，
        #      Core 不持有），保留并重写 5 个（client/center/draft/stats/env-lease），新增 4 个
        #      （05-theme-{catalog,thumbnail,external,session}.js）；最终主题分片 9 个：
        #      catalog、thumbnail、external、client、session、draft、stats、center、env-lease
        # 105 = 104 + 05-resmon-theme.js（v852 资源中心「主题」页签的数据面：页签打开期间经主进程
        #      theme-diag 只读主题包隔离世界的诊断钩子，派生帧率／场景耗时）
        self.assertEqual(len(parts), 106)   # 92（V4.4 §23 经典速度卡五分片退役）+1（重落线合并带入 main 地线新增分片）+1（00-ui-d-composer-status.js）+1（周期消费联动浮层）+9（主题常驻分片，按需下载架构）+1（05-resmon-theme.js）+1（05-sidebar-community-button.js）
        self.assertEqual(assembled, (ROOT / "overlay.js").read_bytes())
        self.assertEqual(assembled, (PLUGIN / "overlay.js").read_bytes())
        self.assertEqual(build_mod.main(["--check"], root=ROOT), 0)

    def test_main_package_manifests_exclude_theme_engine_and_carry_trust_root(self):
        # T26（specs/theme-on-demand.md §12/§13.2）：主包运行文件清单没有 theme-engine.js
        # （随包交付链退役），theme-trust.cjs（主题包信任根）在全部派生清单里且归冷文件／restart-hash。
        sync_spec = importlib.util.spec_from_file_location("sync_plugin_theme_lists", ROOT / "sync_plugin.py")
        sync_mod = importlib.util.module_from_spec(sync_spec)
        sync_spec.loader.exec_module(sync_mod)
        for list_name in ("FILES", "STANDALONE_RUNTIME_FILES", "PLUGIN_RUNTIME_FILES", "RELEASE_PLUGIN_FILES"):
            self.assertNotIn("theme-engine.js", getattr(sync_mod, list_name), list_name)
        self.assertNotIn("theme-engine.js", sync_mod.COLD_FILES)
        self.assertNotIn("theme-engine.js", sync_mod.RESTART_HASH_FILES)
        for list_name in ("FILES", "STANDALONE_RUNTIME_FILES", "PLUGIN_RUNTIME_FILES",
                          "RELEASE_PLUGIN_FILES", "COLD_FILES", "RESTART_HASH_FILES"):
            self.assertIn("theme-trust.cjs", getattr(sync_mod, list_name), list_name)
        self.assertFalse((ROOT / "theme-engine.js").exists(), "根目录运行文件 theme-engine.js 已删除")
        self.assertTrue((ROOT / "theme-trust.cjs").is_file(), "主题包信任根随主包分发")
        self.assertTrue((ROOT / "scripts" / "theme_pkg.py").is_file(), "主题包构建器已登记")

    def test_overlay_has_no_pixi_or_snow_engine_markers(self):
        # T26（specs/theme-on-demand.md §12/§14）：主包 overlay 不含 Pixi 与雪专属标记——
        # 它们随独立签名主题包按需下载（隔离世界执行），src/theme-engine、src/theme-pack 不进 overlay.js。
        overlay = (ROOT / "overlay.js").read_bytes()
        for marker in (b"RaxPixi", b"zuSnowCreateSimulation", b"raxCreateSnowTaleScene"):
            self.assertNotIn(marker, overlay)

    def test_modular_quota_sources_assemble_byte_identically(self):
        build_spec = importlib.util.spec_from_file_location("build_quota_test", ROOT / "scripts" / "build_quota.py")
        build_mod = importlib.util.module_from_spec(build_spec)
        build_spec.loader.exec_module(build_mod)
        assembled, parts = build_mod.assemble_bytes(ROOT / "src" / "quota")
        # v514 消耗明细增至 7；自动核销纯函数层增至 8（05-auto-reset.cjs）；周期引擎增至 9（05-model-usage-periods.cjs）
        self.assertEqual(len(parts), 9)
        self.assertEqual(assembled, (ROOT / "quota-client.cjs").read_bytes())
        self.assertEqual(assembled, (PLUGIN / "quota-client.cjs").read_bytes())
        self.assertEqual(build_mod.main(["--check"], root=ROOT), 0)

    def test_modular_puller_sources_assemble_byte_identically(self):
        build_spec = importlib.util.spec_from_file_location("build_puller_test", ROOT / "scripts" / "build_puller.py")
        build_mod = importlib.util.module_from_spec(build_spec)
        build_spec.loader.exec_module(build_mod)
        assembled, parts = build_mod.assemble_bytes(ROOT / "src" / "puller")
        self.assertEqual(len(parts), 4)
        self.assertEqual(assembled, (ROOT / "model-puller.cjs").read_bytes())
        self.assertEqual(assembled, (PLUGIN / "model-puller.cjs").read_bytes())
        self.assertEqual(build_mod.main(["--check"], root=ROOT), 0)

    def test_modular_sysmon_sources_assemble_byte_identically(self):
        # 资源中心：sysmon-client.cjs 分片化（src/sysmon/ → scripts/build_sysmon.py），
        # 分发文件名与热模块登记不变；拼接产物与根文件、插件副本逐字节一致。
        build_spec = importlib.util.spec_from_file_location("build_sysmon_test", ROOT / "scripts" / "build_sysmon.py")
        build_mod = importlib.util.module_from_spec(build_spec)
        build_spec.loader.exec_module(build_mod)
        assembled, parts = build_mod.assemble_bytes(ROOT / "src" / "sysmon")
        self.assertEqual(len(parts), 6)   # 00-core / 01-cpu-mem / 02-disk / 03-system / 04-electron / 05-client
        self.assertEqual(assembled, (ROOT / "sysmon-client.cjs").read_bytes())
        self.assertEqual(assembled, (PLUGIN / "sysmon-client.cjs").read_bytes())
        self.assertEqual(build_mod.main(["--check"], root=ROOT), 0)

    def test_modular_pet_sources_assemble_byte_identically(self):
        # 宠物素材库：pet-library.cjs 分片化（src/pet/ → scripts/build_pet.py），
        # 拼接产物与根文件、插件副本逐字节一致。
        build_spec = importlib.util.spec_from_file_location("build_pet_test", ROOT / "scripts" / "build_pet.py")
        build_mod = importlib.util.module_from_spec(build_spec)
        build_spec.loader.exec_module(build_mod)
        assembled, parts = build_mod.assemble_bytes(ROOT / "src" / "pet")
        # 11 = 8 + 智能伙伴 3.0 三分片（08-behavior-config / 09-behavior-store / 10-behavior-service，
        # 冻结接口 §0.1「新增代码只进 src/pet/08-*.cjs 起分片」）
        # 12 = 11 + 11-notify-service.cjs（智能伙伴 3.0 系统通知服务）
        # 14 = 12 + 14-anim-ext.cjs（受信动画扩展校验与分发）/ 15-anim-ext-asset.cjs（构建期常量：智谱娘专属扩展
        # 图集内嵌，scripts/build_pet_anim_ext.py 生成）
        # 16 = 14 + 12-env-service.cjs（天气/IP 粗定位：同意门/缓存/单飞/退避）/ 13-chat-service.cjs（受限聊天：
        # 独立历史/每日预算/净化）
        # 20 = 17 + 09-companion-store（PC4 V2 存储）/ 10-companion-coordinator（PC4 协调器）
        # 17 = 20 − P7 删除 V1 行为三分片（08-behavior-config / 09-behavior-store / 10-behavior-service；
        # X03/X14，替代覆盖 = pet-companion-{config,store,coordinator} 测试系列）
        self.assertEqual(len(parts), 17)
        # 图集内嵌，scripts/build_pet_anim_ext.py 生成）   # 00-parse / 01-zip / 02-image / 03-fetch / 04-store / 05-config / 06-service / 07-builtin-asset（v558 内置素材字节）/ 08-10 行为配置与扩展分发器 / 11 通知服务
        self.assertEqual(assembled, (ROOT / "pet-library.cjs").read_bytes())
        self.assertEqual(assembled, (PLUGIN / "pet-library.cjs").read_bytes())
        self.assertEqual(build_mod.main(["--check"], root=ROOT), 0)

    def test_modular_assets_view_sources_assemble_byte_identically(self):
        # 会话资源中心视图页：extension-view-assets.js 分片化（src/assets-view/ → scripts/build_assets_view.py），
        # 产物只在插件目录。不钉分片个数：加一个分片是常规改动，拼接是否丢片由构建器自己的
        # 「目录里有任何未登记条目即报错」与这里的逐字节比较共同守住。
        build_spec = importlib.util.spec_from_file_location("build_assets_view_test", ROOT / "scripts" / "build_assets_view.py")
        build_mod = importlib.util.module_from_spec(build_spec)
        build_spec.loader.exec_module(build_mod)
        assembled, parts = build_mod.assemble_bytes(ROOT)
        self.assertEqual([p.name for p in parts][:1], ["00-head.js"])
        self.assertEqual([p.name for p in parts][-1:], ["90-boot.js"])
        self.assertTrue(assembled.startswith(b"<!doctype html>"), "视图页是完整的 HTML 文档")
        self.assertEqual(assembled, (PLUGIN / "extension-view-assets.js").read_bytes())
        self.assertFalse((ROOT / "extension-view-assets.js").exists(), "视图页产物只进插件目录，不在仓库根")
        self.assertEqual(build_mod.main(["--check"], root=ROOT), 0)

    def test_modular_community_view_sources_assemble_byte_identically(self):
        # 社区讨论视图页：extension-view-community.js 分片化（src/community-view/ → scripts/build_community_view.py），
        # 产物只在插件目录；与 assets-view 同款逐字节比较，分片个数不钉。
        build_spec = importlib.util.spec_from_file_location("build_community_view_test", ROOT / "scripts" / "build_community_view.py")
        build_mod = importlib.util.module_from_spec(build_spec)
        build_spec.loader.exec_module(build_mod)
        assembled, parts = build_mod.assemble_bytes(ROOT)
        self.assertEqual([p.name for p in parts][:1], ["00-head.js"])
        self.assertEqual([p.name for p in parts][-1:], ["99-tail.js"])
        self.assertTrue(assembled.startswith(b"<!doctype html>"), "视图页是完整的 HTML 文档")
        self.assertEqual(assembled, (PLUGIN / "extension-view-community.js").read_bytes())
        self.assertFalse((ROOT / "extension-view-community.js").exists(), "视图页产物只进插件目录，不在仓库根")
        self.assertEqual(build_mod.main(["--check"], root=ROOT), 0)

    def test_release_skill_requires_post_release_pr_merge_and_verification(self):
        text = (ROOT / ".zcode/skills/zcode-github-release/SKILL.md").read_text(encoding="utf-8")
        section = text.split("## 发布后合并源码 PR\n", 1)[1].split("## 收尾\n", 1)[0]
        self.assertIn("创建并合并源码 PR → 验收合并结果", text)
        self.assertIn("完整正式发版默认包含发布后源码 PR 的创建与合并", text)
        for requirement in ("gh pr list", "gh pr create", "gh pr merge", "--match-head-commit",
                            "statusCheckRollup", "MERGED", "远端 base tip", "不移动已发布 tag"):
            self.assertIn(requirement, section)
        self.assertIn("仅预演、仅 Release、仅修改说明或用户明确禁止合并时不执行", text)
        self.assertIn("只进入 PR", section)

    def test_release_skill_is_project_only_and_uses_root_tools(self):
        skill = ROOT / ".zcode" / "skills" / "zcode-github-release"
        text = (skill / "SKILL.md").read_text(encoding="utf-8")
        self.assertIn("name: zcode-github-release", text)
        self.assertIn("--repo OWNER/REPO --out", text)
        self.assertIn("plugin-releases", text)
        self.assertIn("--publish", text)
        self.assertIn("仅供所在仓库使用", text)
        self.assertFalse((skill / "scripts").exists())
        self.assertFalse((PLUGIN / "skills" / "github-release").exists())
        self.assertTrue((skill / "references" / "release-contract.md").is_file())
        for name in ("release_tool.py", "release_unpack.py"):
            self.assertTrue((ROOT / name).is_file())

    def test_release_skill_keeps_channel_branches_fast_forward_only(self):
        # issue #497（#308、#247 同类）：渠道分支被改成无父提交并强推后，市场渠道用户静默卡在旧版本。
        # 技能与规则必须保住「只进不退 + 从用户位置验收」，且不得再出现渠道分支的强推许可或
        # 「宿主整份下载分支」这类未经验证的前提。
        skill = ROOT / ".zcode" / "skills" / "zcode-github-release"
        text = (skill / "SKILL.md").read_text(encoding="utf-8")
        self.assertIn("## 渠道分支不变量（硬约束）\n", text)
        invariant = text.split("## 渠道分支不变量（硬约束）\n", 1)[1].split("\n## ", 1)[0]
        for requirement in ("只进不退", "授权也不能豁免", "消费者验收", "--ff-only", "先取证"):
            self.assertIn(requirement, invariant)
        stage_e = text.split("## 发布更新渠道清单（阶段 E）\n", 1)[1].split("\n## ", 1)[0]
        for requirement in ("记录旧 tip", "消费者验收", "渠道分支不变量"):
            self.assertIn(requirement, stage_e)
        for stale in ("带 lease 强推", "整份下载该分支"):
            self.assertNotIn(stale, text)
        post = (skill / "references" / "post-release.md").read_text(encoding="utf-8")
        self.assertIn("### 消费者验收（渠道分支）\n", post)
        forced = [block for block in re.findall(r"(?ms)^```[a-z]*\n(.*?)^```", post)
                  if "plugin-releases" in block and re.search(r"--force[^ \n]*", block)]
        self.assertEqual(forced, [], "渠道分支的命令块里不得出现强推")
        rules = (ROOT / "docs" / "rules" / "repo-workflow.md").read_text(encoding="utf-8")
        self.assertNotIn("唯一允许的非快进推送", rules)
        self.assertIn("只进不退", rules)


class ReleaseLedgerTests(unittest.TestCase):
    def run_check(self, root):
        document = (ROOT / ".zcode/skills/zcode-github-release/references/pre-publish-checks.md").read_text(encoding="utf-8")
        section = document.split("## VERSION 代际检查\n", 1)[1].split("## 升级链验证\n", 1)[0]
        scripts = re.findall(r"(?ms)^python3 -B - <<'PY'\n(.*?)^PY$", section)
        self.assertEqual(len(scripts), 1, "VERSION 检查必须有且只有一个 Python heredoc")
        env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONDONTWRITEBYTECODE="1")
        return subprocess.run([sys.executable, "-B", "-c", scripts[0]], cwd=str(root),
                              env=env, capture_output=True, encoding="utf-8", timeout=5)

    def test_documented_check_accepts_current_overlay(self):
        result = self.run_check(ROOT)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertRegex(result.stdout, r"VERSION=v[0-9]+(?:\.[0-9]+)? 链长=[0-9]+ OK")
        self.assertEqual(result.stderr, "")

    def test_documented_check_validates_mutated_ledgers(self):
        cases = [
            ("numeric order", 'var VERSION = "v10"; // v9 old → v10 new', True),
            ("hotfix order", 'var VERSION = "v100"; // v99 old → v99.1 fix → v99.2 fix → v100 new', True),
            ("numeric hotfix order", 'var VERSION = "v99.10"; // v99.2 old → v99.10 new', True),
            ("parenthesized label", 'var VERSION = "v99.1"; // v99（旧）→ v99.1（修复）', True),
            ("duplicate", 'var VERSION = "v10"; // v9 old → v9 duplicate → v10 new', False),
            ("out of order", 'var VERSION = "v10"; // v9.1 old → v9 older → v10 new', False),
            ("wrong final label", 'var VERSION = "v10"; // v9 old', False),
            ("empty ledger", 'var VERSION = "v10"; //', False),
            ("missing labels", 'var VERSION = "v10"; // no entries', False),
            ("missing first label", 'var VERSION = "v10"; // old → v10 new', False),
            ("missing middle label", 'var VERSION = "v10"; // v9 old → missing label → v10 new', False),
            ("missing version prefix", 'var VERSION = "v10"; // v9 old → 9.1 missing-prefix → v10 new', False),
            ("uppercase prefix", 'var VERSION = "v10"; // v9 old → V9.1 fix → v10 new', False),
            ("empty middle entry", 'var VERSION = "v10"; // v9 old → → v10 new', False),
            ("missing trailing label", 'var VERSION = "v10"; // v9 old → v10 new → missing label', False),
            ("trailing arrow", 'var VERSION = "v10"; // v9 old → v10 new →', False),
            ("unspaced version labels", 'var VERSION = "v10"; // v9（旧）→v9.1（修复）→v10（新）', True),
            ("description arrows", 'var VERSION = "v10"; // v9 tok→token、6→24 次 → v10 安装→同步', True),
            ("letter suffix", 'var VERSION = "v100"; // v99 old → v99b fix → v100 new', False),
            ("extra numeric component", 'var VERSION = "v100"; // v99 old → v99.1.2 fix → v100 new', False),
            ("malformed label", 'var VERSION = "v100"; // v99 old → vbad fix → v100 new', False),
            ("missing declaration", '// no VERSION declaration', False),
            ("invalid declaration", 'var VERSION = "v99b"; // v99 old', False),
            ("duplicate declarations", 'var VERSION = "v10"; // v10 first\nvar VERSION = "v10"; // v10 second', False),
            ("semicolon duplicate", 'var VERSION = "v10"; // v10 first\n;var VERSION = "v9"; // v9 second', False),
            ("block comment duplicate", 'var VERSION = "v10"; // v10 first\n/* second */ var VERSION = "v9";', False),
            ("multi-variable duplicate", 'var VERSION = "v10"; // v10 first\nvar unused = 0, VERSION = "v9";', False),
            ("let duplicate", 'var VERSION = "v10"; // v10 first\nfunction other() { let VERSION = "v9"; }', False),
            ("same-line duplicate", 'var VERSION = "v10"; var VERSION = "v9"; // v9 second', False),
            ("reassignment", 'var VERSION = "v10"; // v10 first\nVERSION = "v9";', False),
            ("missing inline ledger", 'var VERSION = "v10";', False),
            ("missing source", None, False),
            ("invalid UTF-8", b"\xff", False),
        ]
        for name, content, valid in cases:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                if isinstance(content, bytes):
                    (root / "overlay.js").write_bytes(content)
                elif content is not None:
                    (root / "overlay.js").write_text(content + "\n", encoding="utf-8")
                result = self.run_check(root)
                if valid:
                    self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                    self.assertIn(" OK", result.stdout)
                else:
                    self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
                    self.assertIn("VERSION 台账检查失败", result.stdout)
                    self.assertNotIn(" OK", result.stdout)
                self.assertEqual(result.stderr, "", result.stderr)


class SyncPluginManifestFlagTests(unittest.TestCase):
    """--verify-manifests 曾是幽灵旗标：脚本不识别时未知参数静默走写入同步路径，
    期待只读校验的维护者会被无提示覆盖根产物/插件副本（review 事后发现的 MAJOR）。"""

    @staticmethod
    def _load_sync_plugin():
        spec = importlib.util.spec_from_file_location("sync_plugin_under_test", ROOT / "sync_plugin.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod

    def test_verify_manifests_is_read_only_and_green_on_clean_tree(self):
        import contextlib
        import io
        mod = self._load_sync_plugin()
        watched = [ROOT / "overlay.js", ROOT / "zusage.py", PLUGIN / "overlay.js", PLUGIN / "zusage.py"]
        before = {p: p.read_bytes() for p in watched}
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = mod.main(verify_manifests=True)
        self.assertEqual(rc, 0, buf.getvalue())
        self.assertIn("6 处分发清单一致", buf.getvalue())
        self.assertNotIn("已同步", buf.getvalue(), "verify mode must not copy plugin copies")
        for p in watched:
            self.assertEqual(p.read_bytes(), before[p], f"verify mode must not rewrite {p.name}")

    def test_verify_manifests_reports_drift_as_failure(self):
        import contextlib
        import io
        from unittest import mock
        mod = self._load_sync_plugin()
        buf = io.StringIO()
        with mock.patch.object(mod, "check_manifests", return_value=["fake: drift"]):
            with contextlib.redirect_stdout(buf):
                rc = mod.main(verify_manifests=True)
        self.assertEqual(rc, 1, buf.getvalue())
        self.assertIn("清单漂移", buf.getvalue())

    def test_unknown_flag_is_refused_instead_of_silent_sync(self):
        result = subprocess.run(
            [sys.executable, "-B", str(ROOT / "sync_plugin.py"), "--verify-manifest-typo"],
            capture_output=True, text=True, encoding="utf-8", cwd=ROOT,
        )
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("未知参数", result.stderr)
        self.assertIn("--verify-manifests", result.stderr)


class AntiReworkContractTests(unittest.TestCase):
    """由近一个月高频 Bug / 回滚 / 多轮 Review 返工根因沉淀出的自动化防复发门禁。"""

    @staticmethod
    def _find_bare_tempfile_violations(source_text, label="<inline>"):
        import ast
        forbidden_attrs = {"mkstemp", "mkdtemp", "NamedTemporaryFile", "TemporaryDirectory"}
        tree = ast.parse(source_text, filename=label)
        violations = []
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom) and node.module == "tempfile":
                for alias in node.names:
                    if alias.name in forbidden_attrs:
                        violations.append(f"{label}:{node.lineno} imports tempfile.{alias.name}")
            elif isinstance(node, ast.Call):
                func = node.func
                if (isinstance(func, ast.Attribute)
                        and isinstance(func.value, ast.Name)
                        and func.value.id == "tempfile"
                        and func.attr in forbidden_attrs):
                    violations.append(f"{label}:{node.lineno} calls tempfile.{func.attr}")
                elif isinstance(func, ast.Name) and func.id in forbidden_attrs:
                    violations.append(f"{label}:{node.lineno} calls {func.id}")
        return violations

    def test_runtime_python_modules_forbid_bare_tempfile_mkstemp_and_mkdtemp(self):
        # 根因（issue #360 / PR #361）：Windows 受保护目录上 os.access 看不见 ACL 恒返 True，
        # 标准库 tempfile.mkstemp / mkdtemp / NamedTemporaryFile / TemporaryDirectory 在旧版
        # Python 上会吞 PermissionError 重试 TMP_MAX (2^31-1) 次导致进程永久挂起。
        # 全部分发与运行链 .py 文件必须统一使用 runtime_lock.bounded_mkstemp / bounded_tempdir。
        sync_spec = importlib.util.spec_from_file_location("sync_plugin_for_ast_guard", ROOT / "sync_plugin.py")
        sync_mod = importlib.util.module_from_spec(sync_spec)
        sync_spec.loader.exec_module(sync_mod)
        runtime_py_files = [ROOT / "install.py"]
        for rel in sync_mod.FILES:
            if rel.endswith(".py"):
                runtime_py_files.append(ROOT / rel)
        for rel in sync_mod.PLUGIN_ONLY_FILES:
            if rel.endswith(".py"):
                runtime_py_files.append(PLUGIN / rel)
        violations = []
        for path in runtime_py_files:
            violations.extend(
                self._find_bare_tempfile_violations(path.read_text(encoding="utf-8"), str(path.relative_to(ROOT)))
            )
        self.assertEqual(violations, [], "运行/安装链严禁裸调 tempfile.mkstemp/mkdtemp，请改用 runtime_lock.bounded_mkstemp/bounded_tempdir")
        # 负向变异自检：确认 AST 守卫能捕获属性调用、裸名调用与 from tempfile import 别名导入
        self.assertTrue(self._find_bare_tempfile_violations("import tempfile\ntempfile.mkstemp()\n", "mut1"))
        self.assertTrue(self._find_bare_tempfile_violations("from tempfile import mkdtemp as md\n", "mut2"))
        self.assertTrue(self._find_bare_tempfile_violations("NamedTemporaryFile()\n", "mut3"))

    def test_sync_plugin_wires_desktop_shard_builders_only(self):
        # 根因：分片化后若 sync_plugin._maybe_build_bundles 漏接任一构建器，分片改动不会进入根产物与插件副本。
        from unittest import mock
        sync_spec = importlib.util.spec_from_file_location("sync_plugin_builder_wire_test", ROOT / "sync_plugin.py")
        sync_mod = importlib.util.module_from_spec(sync_spec)
        sync_spec.loader.exec_module(sync_mod)
        called = []

        def fake_load(name, path):
            m = mock.MagicMock()
            m.main.side_effect = lambda argv, root=None: (called.append((Path(path).name, list(argv))), 0)[1]
            return m

        with mock.patch.object(sync_mod, "_load_module", side_effect=fake_load):
            self.assertTrue(sync_mod._maybe_build_bundles(ROOT, check_only=True))
        self.assertEqual(
            called,
            [
                ("build_overlay.py", ["--check"]),
                ("build_quota.py", ["--check"]),
                ("build_puller.py", ["--check"]),
                ("build_sysmon.py", ["--check"]),
                ("build_pet.py", ["--check"]),
                ("build_theme.py", ["--check"]),
                ("build_market.py", ["--check"]),
                ("theme_pkg.py", ["--check"]),
                ("build_assets_view.py", ["--check"]),
                ("build_market_view.py", ["--check"]),   # 市场行情中心视图页（#964 接线时漏更新本清单，每日巡检 2026-12-17）
                ("build_community_view.py", ["--check"]),   # 社区讨论视图页
            ],
        )

    def test_sync_plugin_check_never_skips_a_missing_builder(self):
        # 去重后 check_all 只经 sync_plugin.py --check 跑全部构建校验：缺构建脚本必须失败并点名，
        # 不能静默跳过（原先的 continue 会让构建器缺失时 --check 假绿）。严格性在 CLI（main 的
        # check_only 路径，check_all 走的就是它）：_maybe_build_bundles 本身保持残缺树跳过语义
        # （独立安装器夹具、局部检出会直接调它，test_mobile_userscript_build 以此为契约）
        from unittest import mock
        sync_spec = importlib.util.spec_from_file_location("sync_plugin_missing_builder_test", ROOT / "sync_plugin.py")
        sync_mod = importlib.util.module_from_spec(sync_spec)
        sync_spec.loader.exec_module(sync_mod)
        stub = mock.MagicMock()
        stub.main.return_value = 0
        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            (tmp_root / "scripts").mkdir()
            (tmp_root / "scripts" / "build_overlay.py").write_text("# stub\n", encoding="utf-8")
            out = io.StringIO()
            with mock.patch.object(sync_mod, "ROOT", tmp_root), \
                    mock.patch.object(sync_mod, "_load_module", return_value=stub), contextlib.redirect_stdout(out):
                self.assertEqual(sync_mod.main(check_only=True), 1)
            self.assertEqual(out.getvalue().splitlines(), ["缺少构建脚本: scripts/build_quota.py"])
            self.assertEqual(stub.main.call_count, 0, "CLI 层缺构建脚本即停，不起任何构建器")
            # 助手层保持旧语义：残缺树（只有 overlay 构建器）check_only 跳过缺失构建器、照常通过
            with mock.patch.object(sync_mod, "_load_module", return_value=stub), contextlib.redirect_stdout(io.StringIO()):
                self.assertTrue(sync_mod._maybe_build_bundles(tmp_root, check_only=True))
            self.assertEqual(stub.main.call_count, 1, "助手层照常校验存在的构建器")

    def test_sync_plugin_names_the_builder_that_failed_its_check(self):
        # check_all 把全部构建校验都交给 sync_plugin.py --check 在进程内跑：哪个构建器没过必须由它点名
        # （check_all 靠这一行把失败归到具体构建器名下），否则失败只会显示成一条 sync_plugin.py --check
        from unittest import mock
        sync_spec = importlib.util.spec_from_file_location("sync_plugin_failed_builder_test", ROOT / "sync_plugin.py")
        sync_mod = importlib.util.module_from_spec(sync_spec)
        sync_spec.loader.exec_module(sync_mod)
        failing = mock.MagicMock()
        failing.main.return_value = 1
        for check_only in (True, False):
            out = io.StringIO()
            with self.subTest(check_only=check_only), mock.patch.object(sync_mod, "_load_module", return_value=failing), \
                    contextlib.redirect_stdout(out):
                self.assertFalse(sync_mod._maybe_build_bundles(ROOT, check_only=check_only))
            self.assertEqual(out.getvalue().splitlines(),
                             ["构建校验失败: scripts/build_overlay.py" + (" --check" if check_only else "")])
        self.assertEqual(failing.main.call_count, 2, "每个模式都在第一个没过的构建器处停下，不接着跑后面的")

    def test_sync_plugin_check_does_not_create_the_plugin_directory(self):
        # --check 是只读检查（预检、CI 都调它）：不能顺手建出 plugins/ 目录；不带 --check 才真同步
        from unittest import mock
        sync_spec = importlib.util.spec_from_file_location("sync_plugin_read_only_check_test", ROOT / "sync_plugin.py")
        sync_mod = importlib.util.module_from_spec(sync_spec)
        sync_spec.loader.exec_module(sync_mod)
        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            plugin = tmp_root / "plugins" / sync_mod.PLUGIN_NAME
            (tmp_root / "zusage.py").write_text("# x\n", encoding="utf-8")
            out = io.StringIO()
            with mock.patch.object(sync_mod, "ROOT", tmp_root), mock.patch.object(sync_mod, "PLUGIN", plugin), \
                    mock.patch.object(sync_mod, "FILES", ("zusage.py",)), \
                    mock.patch.object(sync_mod, "_BUNDLE_BUILDERS", ()), \
                    mock.patch.object(sync_mod, "_maybe_build_bundles", return_value=True), \
                    mock.patch.object(sync_mod, "check_manifests", return_value=[]), \
                    contextlib.redirect_stdout(out):
                self.assertEqual(sync_mod.main(check_only=True), 1, "副本缺失如实报过期")
                self.assertFalse(plugin.exists(), "--check 不得创建插件目录")
                self.assertIn("插件副本过期: zusage.py", out.getvalue())
                self.assertEqual(sync_mod.main(check_only=False), 0)
            self.assertTrue((plugin / "zusage.py").is_file(), "不带 --check 才真同步")

    def test_build_puller_rejects_unknown_flags_stray_files_and_drift(self):
        # 行为级守卫：锁定新增 build_puller.py 的未知参数拒绝、杂散文件防丢片与漂移检测。
        build_spec = importlib.util.spec_from_file_location("build_puller_guard_test", ROOT / "scripts" / "build_puller.py")
        build_mod = importlib.util.module_from_spec(build_spec)
        build_spec.loader.exec_module(build_mod)
        self.assertEqual(build_mod.main(["--unknown-flag"], root=ROOT), 2)
        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            src_dir = tmp_root / "src" / "puller"
            src_dir.mkdir(parents=True)
            (src_dir / "00-part.cjs").write_text("// ok\n", encoding="utf-8")
            (src_dir / "stray.cjs").write_text("// stray\n", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "stray\\.cjs"):
                build_mod.assemble_bytes(src_dir)
            (src_dir / "stray.cjs").unlink()
            (tmp_root / "model-puller.cjs").write_text("// stale\n", encoding="utf-8")
            self.assertEqual(build_mod.main(["--check"], root=tmp_root), 1)
            self.assertEqual(build_mod.main([], root=tmp_root), 0)
            self.assertEqual(build_mod.main(["--check"], root=tmp_root), 0)

    def test_build_overlay_rejects_unfoldable_version_ledger(self):
        # 每日巡检 WDA-118：台账折叠正则不中时原先静默跳过，产物带着多行台账出仓、VERSION 声明失去
        # 同行台账注释，直到发版前的代际检查才红（#759 在台账块末尾留了一行合并冲突标记）。
        build_spec = importlib.util.spec_from_file_location("build_overlay_guard_test", ROOT / "scripts" / "build_overlay.py")
        build_mod = importlib.util.module_from_spec(build_spec)
        build_spec.loader.exec_module(build_mod)
        with tempfile.TemporaryDirectory() as tmp:
            src_dir = Path(tmp)
            part = src_dir / "06-instance.js"
            part.write_text('/* VERSION 台账：\n * v1 old\n * → v2 new\n */\nvar VERSION = "v2";\n', encoding="utf-8")
            assembled, _ = build_mod.assemble_bytes(src_dir)
            self.assertIn('var VERSION = "v2";   //v1 old → v2 new', assembled.decode("utf-8"))
            for label, junk in (("合并冲突标记", ">>>>>>> origin/main\n"), ("空行", "\n"), ("不带星号的行", "plain text\n")):
                with self.subTest(junk=label):
                    part.write_text('/* VERSION 台账：\n * v1 old\n' + junk + ' */\nvar VERSION = "v2";\n', encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, "折叠未生效"):
                        build_mod.assemble_bytes(src_dir)

    def test_overlay_own_layer_modals_have_boot_cleanup_and_exemption_symmetry(self):
        # 根因（v317 / v334 / v342）：新增全屏弹层/遮罩若漏挂 00 启动自清选择器、isOwnOverlay()、
        # OWN_LAYER_SEL（modalOpen 豁免）或 12 dispose()，会导致打开弹窗时设置面板被自动收起或热更残留。
        boot_src = (ROOT / "src" / "overlay" / "00-boot-state-i18n.js").read_text(encoding="utf-8")
        sub_src = (ROOT / "src" / "overlay" / "10-instance-subpanel-and-composer.js").read_text(encoding="utf-8")
        dispose_src = (ROOT / "src" / "overlay" / "12-instance-mount-and-boot.js").read_text(encoding="utf-8")
        # 三处登记都是「基线一处＋后加的各自单独成行、带 zu-theme-wire 标记的接线」（规格 theme-on-demand §14：新增接线不混进既有那一行），
        # 所以逐处收全再比。只认第一处的话，主题「自定义配置」弹框（.zu-theme-cfg，2026-12-20）一加就假红，
        # 而 += 追加进 OWN_LAYER_SEL 的选择器反而没人管（2026-12-20 #1000 宽回归时发现）。
        boot_selectors = {s.strip() for lit in re.findall(r'document\.querySelectorAll\("([^"]+)"\)\.forEach\(function\s*\(el\)\s*\{\s*el\.remove\(\);', boot_src) for s in lit.split(",") if s.strip()}
        self.assertTrue(boot_selectors, "00-boot-state-i18n.js 必须包含启动自清 querySelectorAll(...).remove()")
        m_own = re.search(r'var OWN_LAYER_SEL = "([^"]+)";', sub_src)
        self.assertIsNotNone(m_own, "10-instance-subpanel-and-composer.js 必须定义 OWN_LAYER_SEL")
        own_selectors = [s.strip() for lit in [m_own.group(1)] + re.findall(r'OWN_LAYER_SEL \+= "([^"]+)";', sub_src) for s in lit.split(",") if s.strip()]
        m_is_own = re.search(r'function isOwnOverlay\(el\)\s*\{(.*?)\n    \}', sub_src, re.S)
        self.assertIsNotNone(m_is_own, "10-instance-subpanel-and-composer.js 必须定义 isOwnOverlay")
        is_own_selectors = {s.strip() for lit in re.findall(r'el\.closest\("([^"]+)"\)', m_is_own.group(1)) for s in lit.split(",") if s.strip()}
        self.assertTrue(is_own_selectors, "isOwnOverlay() 里至少要有一处 el.closest(\"…\")")
        for sel in own_selectors:
            self.assertIn(sel, boot_selectors, f"OWN_LAYER_SEL 中的 {sel} 必须在 00 启动自清选择器集合中精确登记")
            if sel != ".zusage-panel":
                self.assertIn(sel, is_own_selectors, f"OWN_LAYER_SEL 中的 {sel} 必须在 isOwnOverlay() 中豁免")
        m_dispose = re.search(r'function dispose\(\)\s*\{(.*?)\n    \}', dispose_src, re.S)
        self.assertIsNotNone(m_dispose, "12-instance-mount-and-boot.js 必须定义 dispose()")
        dispose_body = m_dispose.group(1)
        for cleanup_call in ("closeCompactDlg()", "cleanupMpModal()", "panel.remove()", "subPanel.remove()", "tip.remove()"):
            self.assertIn(cleanup_call, dispose_body, f"dispose() 必须调用 {cleanup_call} 清理实例浮层/弹窗")

    def test_three_way_db_path_override_contract_is_locked(self):
        # 根因（issue #279 / #294 / #314）：本地库路径解析横跨 zusage.py、token_rate.py、inject-main.cjs，
        # 任一端漏同步 hosts.zcode.db_path 都会造成静默错读或主桥去重戳失灵。
        zusage_src = (ROOT / "zusage.py").read_text(encoding="utf-8")
        rate_src = (ROOT / "token_rate.py").read_text(encoding="utf-8")
        inject_src = (ROOT / "inject-main.cjs").read_text(encoding="utf-8")
        test_src = (ROOT / "tests" / "test_token_rate_db_override.py").read_text(encoding="utf-8")
        self.assertIn("def zcode_db_path(", zusage_src)
        self.assertIn("def _configured_db_path(", rate_src)
        self.assertIn("function resolveConfiguredDbPath(", inject_src)
        self.assertRegex(inject_src, r"function dbFile\(\)\s*\{[^}]*resolveConfiguredDbPath\(\)")
        self.assertIn("def test_node_inject_main_matches_python_across_all_scenarios(", test_src)


class ColdFileDocTests(unittest.TestCase):
    """发版文档「重启要求」里的冷文件 diff 命令是给人照抄的：示例清单落后于 sync_plugin.py 时，
    只动 account-* / pet-library / python-runtime / fastfetch-manager 的 PR 会被误判成「无需重启」。"""

    @staticmethod
    def _load_sync_plugin():
        spec = importlib.util.spec_from_file_location("sync_plugin_cold_file_doc", ROOT / "sync_plugin.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod

    def test_restart_command_lists_every_cold_file(self):
        mod = self._load_sync_plugin()
        hot_files = {"overlay.js", "zusage.py"}
        asar_py = {"renderer_bridge.py", "patch_install.py", "pending_zip_patch.py"}
        expected = set(mod.COLD_FILES) | (set(mod.RESTART_HASH_FILES) - hot_files) | asar_py
        document = (ROOT / ".zcode/skills/zcode-github-release/references/pre-publish-checks.md").read_text(encoding="utf-8")
        section = document.split("## 重启要求\n", 1)[1].split("\n## ", 1)[0]
        commands = re.findall(r"(?m)^git diff --name-only PREV_TAG\.\.TARGET -- (.+)$", section)
        self.assertEqual(len(commands), 1, "「重启要求」必须有且只有一条冷文件 diff 命令")
        self.assertEqual(set(commands[0].split()), expected)


class TestPC4ParityGates(unittest.TestCase):
    """PC4 Beta 防漂移门（R3-3/R2 流程性复发收口）：corpus 唯一源与 ui-lab 生成物的字节一致
    门挂进 CI 可达的测试面（check_all 全量必经本文件）。"""

    def test_corpus_unique_source_check(self):
        # docs/pc4/corpus.json ↔ 05-pet-corpus-data.js / src/pet/16-corpus-data.cjs 逐字节一致
        rc = subprocess.run(
            [sys.executable, "-B", str(ROOT / "scripts" / "build_corpus.py"), "--check"],
            capture_output=True, text=True, encoding="utf-8", cwd=str(ROOT),
        )
        self.assertEqual(rc.returncode, 0, rc.stderr or rc.stdout)

    def test_ui_lab_generated_parity(self):
        # docs/ui/ui-lab.html 与 overlay 分片同步（R2/R3 三次流程性红：动 overlay 必须重生成）
        rc = subprocess.run(
            [sys.executable, "-B", str(ROOT / "scripts" / "ui_lab_build.py"), "--check"],
            capture_output=True, text=True, encoding="utf-8", cwd=str(ROOT),
        )
        self.assertEqual(rc.returncode, 0, rc.stderr or rc.stdout)


if __name__ == "__main__":
    unittest.main()
