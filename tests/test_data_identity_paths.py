# -*- coding: utf-8 -*-
"""D1 身份审计事实锁（RaxBox 改名 R2 · A03）：zusage.py 侧的路径解析集合不随品牌／仓库变量变化。

锁的事实（prepare/data.md D1「默认零搬迁」）：
  1. CONFIG_PATH 靠近脚本（zusage.py:140）；host_config 两跳合并——脚本目录 config.json 先到者优先，
     缺键由 <home>/.zcode/zcode-token-usage-statusbar/config.json 补齐（zusage.py:267-289）。
  2. resolve_db_path 四层链（zusage.py:95-136）：env ZCODE_SESSION_DB_PATH / ZCODE_SESSION_DB
     （键序取后、空值弃用）→ <home>/.zcode/cli/config.json storage.sessionDbPath →
     setting.json dataBaseDir / env ZCODE_DATA_BASE_DIR（绝对 + 存在 + 写入新鲜度仲裁）→
     默认 <home>/.zcode/cli/db/db.sqlite。
  3. zcode_db_path：config.hosts.zcode.db_path（字符串才认，~/$VAR 展开）> 模块级 DB_PATH
     （zusage.py:317-323）；显式 false / 空串 / 非字符串一律回落，不产生第二套目录。
  4. 改名 RaxBox 不引入任何按仓库名／品牌名／显示名派生路径的输入：无关 env
     （RAXBOX_*、GITHUB_REPOSITORY、npm_package_name 等）在场与否，解析结果逐字节一致。

全部用隔离 HOME／注入参数，绝不触碰真实 ~/.zcode。
"""
import importlib.util
import json
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parents[1]

# 与本审计无关的品牌／仓库类环境变量：它们在场不得改变任何路径解析（D1 零搬迁主断言）。
_BRAND_ENV = {
    "RAXBOX_NAME": "RaxBox",
    "RAXBOX_REPO": "ByteRax/RaxBox",
    "GITHUB_REPOSITORY": "ByteRax/RaxBox",
    "npm_package_name": "raxbox",
    "ZCODE_APP_NAME": "RaxBox",
    "PLUGIN_NAME": "RaxBox",
}


def load_zusage():
    spec = importlib.util.spec_from_file_location("a03_identity_zusage", REPO / "zusage.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class IdentityPathsTestBase(unittest.TestCase):
    """隔离 HOME 下加载真实 zusage.py。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="a03-identity-")
        self.addCleanup(self._tmp.cleanup)
        self.root = Path(self._tmp.name).resolve()
        self.home = self.root / "home"
        self.home.mkdir()
        patcher = mock.patch.dict(os.environ, {"HOME": str(self.home), "USERPROFILE": str(self.home)})
        patcher.start()
        self.addCleanup(patcher.stop)
        # 进程里可能残留宿主注入的 ZCODE_* / ZUSAGE_*：一律清掉，测试自给自足。
        for key in list(os.environ):
            if key.startswith(("ZCODE_", "ZUSAGE_")):
                del os.environ[key]
        self.zusage = load_zusage()

    # ---------- 样本工具 ----------
    def write(self, path, obj):
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")
        return path

    def make_db(self, path):
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        con = sqlite3.connect(str(path))
        con.execute("create table model_usage (id text primary key, session_id text, started_at integer)")
        con.commit()
        con.close()
        return path


class TestDbPathChain(IdentityPathsTestBase):
    def test_default_is_home_zcode_cli_db(self):
        self.assertEqual(self.zusage.resolve_db_path(env={}, home=self.home),
                         self.home / ".zcode" / "cli" / "db" / "db.sqlite")

    def test_env_alias_last_key_wins_and_empty_discards(self):
        db_a = self.make_db(self.root / "db-a" / "db.sqlite")
        db_b = self.make_db(self.root / "db-b" / "db.sqlite")
        env = {"ZCODE_SESSION_DB_PATH": str(db_a), "ZCODE_SESSION_DB": str(db_b)}
        self.assertEqual(self.zusage.resolve_db_path(env=env, home=self.home), db_b)
        # 键序取后：后值含空串时该来源整级弃用，落到下一层（这里无 CLI config → 默认）
        env = {"ZCODE_SESSION_DB_PATH": str(db_a), "ZCODE_SESSION_DB": "  "}
        self.assertEqual(self.zusage.resolve_db_path(env=env, home=self.home),
                         self.home / ".zcode" / "cli" / "db" / "db.sqlite")

    def test_cli_config_session_db_path_relative_ignored(self):
        db = self.make_db(self.root / "db-c" / "db.sqlite")
        self.write(self.home / ".zcode" / "cli" / "config.json",
                   {"storage": {"sessionDbPath": str(db)}})
        self.assertEqual(self.zusage.resolve_db_path(env={}, home=self.home), db)
        # 相对路径按宿主同款「未知跳过」：忽略该来源继续逐级回落
        self.write(self.home / ".zcode" / "cli" / "config.json",
                   {"storage": {"sessionDbPath": "rel/db.sqlite"}})
        self.assertEqual(self.zusage.resolve_db_path(env={}, home=self.home),
                         self.home / ".zcode" / "cli" / "db" / "db.sqlite")

    def test_migration_candidate_freshness_arbitration(self):
        """dataBaseDir 候选：存在且写入不落后 HOME 库才采纳；HOME 库未建仍采纳（#279 真迁移）。"""
        base = self.root / "migrated"
        cand = self.make_db(base / ".zcode" / "cli" / "db" / "db.sqlite")
        self.write(self.home / ".zcode" / "v2" / "setting.json", {"dataBaseDir": str(base)})
        # HOME 库未建：候选是唯一数据源，直接采纳
        self.assertEqual(self.zusage.resolve_db_path(env={}, home=self.home), cand)
        # HOME 库更新：候选陈旧，按默认
        home_db = self.make_db(self.home / ".zcode" / "cli" / "db" / "db.sqlite")
        os.utime(cand, (1_000_000, 1_000_000))
        os.utime(home_db, (2_000_000, 2_000_000))
        self.assertEqual(self.zusage.resolve_db_path(env={}, home=self.home), home_db)
        # 候选更新（>=）：采纳候选
        os.utime(cand, (3_000_000, 3_000_000))
        self.assertEqual(self.zusage.resolve_db_path(env={}, home=self.home), cand)

    def test_env_data_base_dir_fallback(self):
        base = self.root / "envbase"
        cand = self.make_db(base / ".zcode" / "cli" / "db" / "db.sqlite")
        self.assertEqual(self.zusage.resolve_db_path(env={"ZCODE_DATA_BASE_DIR": str(base)}, home=self.home), cand)
        # 候选不存在：跳过该级落默认
        self.assertEqual(
            self.zusage.resolve_db_path(env={"ZCODE_DATA_BASE_DIR": str(self.root / "nope")}, home=self.home),
            self.home / ".zcode" / "cli" / "db" / "db.sqlite")

    def test_spaces_and_cjk_paths(self):
        weird = self.root / "带 空格 目录" / "db.sqlite"
        self.make_db(weird)
        self.assertEqual(self.zusage.resolve_db_path(env={"ZCODE_SESSION_DB_PATH": str(weird)}, home=self.home), weird)


class TestHostConfigTwoHop(IdentityPathsTestBase):
    def second_hop(self):
        return self.home / ".zcode" / "zcode-token-usage-statusbar" / "config.json"

    def test_missing_keys_filled_by_second_hop(self):
        self.write(self.second_hop(), {"lang": "en", "host": "workbuddy",
                                       "hosts": {"zcode": {"db_path": str(self.root / "x.sqlite")}}})
        merged = self.zusage.host_config()
        self.assertEqual(merged.get("lang") is None, True, "host_config 只取 host/hosts/agents，lang 不在其列")
        self.assertEqual(merged.get("host"), "workbuddy")
        self.assertEqual(merged["hosts"]["zcode"]["db_path"], str(self.root / "x.sqlite"))

    def test_conflict_first_hop_wins_whole_entry(self):
        self.write(REPO / "config.json", {"host": "zcode",
                                          "hosts": {"zcode": {"db_path": "/first/hop.sqlite"}}})
        self.addCleanup(lambda: (REPO / "config.json").unlink(missing_ok=True))
        self.write(self.second_hop(), {"host": "workbuddy",
                                       "hosts": {"zcode": {"db_path": "/second/hop.sqlite"},
                                                 "workbuddy": {"db_path": "/wb.sqlite"}}})
        merged = self.zusage.host_config()
        self.assertEqual(merged.get("host"), "zcode", "冲突时先到者（脚本目录）整段胜出")
        self.assertEqual(merged["hosts"]["zcode"]["db_path"], "/first/hop.sqlite")
        self.assertEqual(merged["hosts"]["workbuddy"]["db_path"], "/wb.sqlite", "缺键仍由第二跳补齐")

    def test_explicit_false_and_empty_fall_back_to_db_path(self):
        module_db = self.make_db(self.root / "module" / "db.sqlite")
        self.zusage.DB_PATH = str(module_db)
        self.addCleanup(setattr, self.zusage, "DB_PATH", str(module_db))
        for bad in (False, "", "   ", 123, None):
            self.write(self.second_hop(), {"hosts": {"zcode": {"db_path": bad}}})
            self.assertEqual(self.zusage.zcode_db_path(), module_db,
                             f"db_path={bad!r} 非字符串即回落 DB_PATH，不得建第二套目录")

    def test_db_path_expansion_spaces_cjk_tilde_var(self):
        target = self.root / "项目 路径" / "db.sqlite"
        self.make_db(target)
        self.write(self.second_hop(), {"hosts": {"zcode": {"db_path": str(target)}}})
        self.assertEqual(self.zusage.zcode_db_path(), target)
        # ~ 与 $VAR 展开（同 token_rate / inject-main 规则）
        os.environ["A03_DB_DIR"] = str(self.root / "项目 路径")
        self.write(self.second_hop(), {"hosts": {"zcode": {"db_path": "$A03_DB_DIR/db.sqlite"}}})
        self.assertEqual(self.zusage.zcode_db_path(), target)
        self.write(self.second_hop(), {"hosts": {"zcode": {"db_path": "~/带 空格/a03.sqlite"}}})
        self.assertEqual(self.zusage.zcode_db_path(), self.home / "带 空格" / "a03.sqlite")

    def test_case_insensitive_no_second_directory(self):
        """macOS/Windows 大小写不敏感：解析链不做大小写归一、不派生新目录——配置什么样就返回什么样，
        字符串不同但文件系统指向同一文件（不产生第二套 RaxBox 目录的前提是根本不按名字造目录）。"""
        target = self.make_db(self.root / "DataDir" / "db.sqlite")
        self.assertEqual(self.zusage.resolve_db_path(env={"ZCODE_SESSION_DB_PATH": str(target).upper()},
                                                     home=self.home), Path(str(target).upper()))
        self.assertTrue(target.exists())


class TestBrandInvariance(IdentityPathsTestBase):
    """D1 主断言：品牌／仓库类 env 全开 vs 全无，路径解析结果逐项相等。"""

    def setUp(self):
        super().setUp()
        db = self.make_db(self.root / "db" / "db.sqlite")
        self.write(self.home / ".zcode" / "cli" / "config.json", {"storage": {"sessionDbPath": str(db)}})
        self.write(self.home / ".zcode" / "zcode-token-usage-statusbar" / "config.json",
                   {"host": "workbuddy", "hosts": {"workbuddy": {"db_path": "~/wb 假目录/wb.sqlite"}}})
        base = self.root / "migrated"
        self.make_db(base / ".zcode" / "cli" / "db" / "db.sqlite")
        self.write(self.home / ".zcode" / "v2" / "setting.json", {"dataBaseDir": str(base)})
        self.envs = ({}, dict(_BRAND_ENV))

    def test_resolution_chain_brand_invariant(self):
        results = []
        for env in self.envs:
            with mock.patch.dict(os.environ, env):
                results.append({
                    "zcode_db": str(self.zusage.zcode_db_path()),
                    "workbuddy_db": str(self.zusage.workbuddy_db_path()),
                    "resolve": str(self.zusage.resolve_db_path(env=dict(env), home=self.home)),
                    "resolve_default": str(self.zusage.resolve_db_path(env={}, home=self.home)),
                    "host": self.zusage.resolve_host(cfg={}),
                    "host_config": json.dumps(self.zusage.host_config(), sort_keys=True, ensure_ascii=False),
                })
        # 品牌类 env 全开 vs 全无：所有解析逐项相等
        self.assertEqual(results[1], results[0])
        # 文档化的 ZCODE_* env 行为本身不受品牌 env 影响：同带同不带结果一致
        documented = {"ZCODE_SESSION_DB": "~/又 一个/wb 场景.sqlite"}
        with mock.patch.dict(os.environ, documented):
            solo = str(self.zusage.resolve_db_path(env=dict(documented), home=self.home))
        with mock.patch.dict(os.environ, {**documented, **_BRAND_ENV}):
            with_brand = str(self.zusage.resolve_db_path(env=dict(documented, **_BRAND_ENV), home=self.home))
        self.assertEqual(with_brand, solo)

    def test_load_config_ignores_brand_env(self):
        cfgs = []
        for env in self.envs:
            with mock.patch.dict(os.environ, env):
                cfgs.append(json.dumps(self.zusage.load_config(), sort_keys=True))
        self.assertEqual(len(set(cfgs)), 1)

    def test_source_has_no_brand_derived_literals(self):
        """源码静态锁：zusage.py 的第二跳与 req-capture 都是固定字面量，没有按品牌拼接目录的表达式。"""
        source = (REPO / "zusage.py").read_text(encoding="utf-8")
        self.assertIn('Path.home() / ".zcode" / "zcode-token-usage-statusbar" / "config.json"', source)
        self.assertIn('Path.home() / ".zcode" / "zcode-token-usage-statusbar" / "req-capture"', source)
        for banned in ("getenv(\"RAXBOX", 'os.environ.get("RAXBOX', 'joinpath("RaxBox"', '/ "RaxBox"'):
            self.assertNotIn(banned, source)


if __name__ == "__main__":
    unittest.main()
