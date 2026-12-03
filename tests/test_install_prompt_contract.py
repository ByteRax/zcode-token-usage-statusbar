# -*- coding: utf-8 -*-
"""README 安装文案的技能化契约。

三份 README 统一以 zcode-statusbar-install 技能作为安装入口，这里锁定：
1. README.md 与 README.zh-CN.md 保持逐字节一致；
2. 安装文案包含技能资产三件套、SHA256 校验指引与 docs/SKILL-INSTALL.md；
3. 明确要求完全退出重开、禁止自动重启、禁止跳过错误，不再回退到 /install-overlay 裸命令。
"""
import re
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
README = ("README.md", "README.zh-CN.md", "README.en.md")
ANCHOR = "zcode-statusbar-install-skill.zip"


def install_prompt(name):
    """安装文案 = 含 zcode-statusbar-install-skill.zip 的那个 text 代码块。"""
    blocks = [block for block in re.findall(r"^```text\n(.*?)\n```", (ROOT / name).read_text(encoding="utf-8"),
                                          re.S | re.M) if ANCHOR in block]
    if len(blocks) != 1:
        raise AssertionError("%s 里含 %r 的 text 代码块应有 1 个，实际 %d 个" % (name, ANCHOR, len(blocks)))
    return blocks[0]


class InstallPromptContractTests(unittest.TestCase):
    def test_chinese_readmes_stay_identical(self):
        self.assertEqual((ROOT / "README.md").read_bytes(), (ROOT / "README.zh-CN.md").read_bytes())

    def test_prompt_covers_skill_bootstrap_and_verification(self):
        needles = (
            "zcode-statusbar-install",
            "zcode-statusbar-install-skill.zip",
            "skill-bootstrap.py",
            "zcode-statusbar-install-skill.manifest.json",
            "docs/SKILL-INSTALL.md",
            "SHA256",
            "~/.zcode/skills/",
        )
        for name in README:
            with self.subTest(readme=name):
                prompt = install_prompt(name)
                for needle in needles:
                    self.assertIn(needle, prompt, "%s 的安装文案缺少：%s" % (name, needle))

    def test_prompt_does_not_regress_to_slash_install_overlay(self):
        for name in README:
            with self.subTest(readme=name):
                prompt = install_prompt(name)
                self.assertNotIn("/install-overlay", prompt)

    def test_prompt_forbids_auto_restart_and_silent_skips(self):
        expectations = {
            "README.md": ("不要自动重启", "不要跳过错误"),
            "README.zh-CN.md": ("不要自动重启", "不要跳过错误"),
            "README.en.md": ("do not restart ZCode automatically", "do not skip errors"),
        }
        for name, needles in expectations.items():
            with self.subTest(readme=name):
                prompt = install_prompt(name)
                for needle in needles:
                    self.assertIn(needle, prompt, "%s 的安装文案缺少：%s" % (name, needle))


if __name__ == "__main__":
    unittest.main()
