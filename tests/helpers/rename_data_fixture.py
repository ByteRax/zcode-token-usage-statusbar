# -*- coding: utf-8 -*-
"""RaxBox 改名 R2 · A03 合成数据差分夹具（prepare/data.md D2）。

在隔离样本目录里铺一份「老用户」完整形态（全部合成值，无任何真实用户数据／路径／密钥）：

  <sample>/meta.json                          冻结钟与时区元数据（驱动据此注入）
  <sample>/home/                              隔离 HOME（也是 USERPROFILE）
    .zcode/cli/db/db.sqlite                   宿主会话库——按 docs/rules/tests.md §4 真实口径铺：
                                              请求完成才一次性 INSERT、model_usage.started_at 毫秒、
                                              session_id 是 session_＋长串、compact 行带 query_source='compact'
    .zcode/cli/config.json                    宿主 CLI 配置（无 storage.sessionDbPath：验证四级链落默认库）
    .zcode/zusage-pets/…                      桌面伙伴配置与状态（pet-library.cjs 存储形状）
    .zcode/zcode-token-usage-statusbar/
      config.json                             第二跳配置（缺键补齐跳；带未知键，不带 db_path 覆盖）
      req-capture/.keep                       req-capture 目录占位
  <sample>/userData/raxbox-theme/…            旧主题（已装主题目录与配置，inject-main.cjs:4489 根形状）
  <sample>/runtime/                           运行目录内容源（驱动复制进两棵树的 stage）
    config.json                               主配置：额度关闭（显式 false）＋未知键 raxboxFuture
    quota-secrets.json                        假密钥 0600，值 FAKE-TOKEN-DO-NOT-USE
    plugin-update.json                        已存在的迁移记录 repoMigration（updater 状态形状）
  <sample>/renderer-prefs.json                zusage3.* 持久偏好快照（localStorage 字符串形状；
                                              不铺心跳等易变键——见 HEARTBEAT_KEY_PREFIXES）

覆盖场景：旧主题、桌面伙伴、手动排序、额度关闭、未知配置键、假密钥、同名不同路径项目、
跨日请求、已存在的迁移记录。固定时区 Asia/Shanghai ＋ 冻结钟（驱动把 FROZEN_* 注入 CLI 子进程）。
"""
import json
import os
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

TZ_NAME = "Asia/Shanghai"
_SH = timezone(timedelta(hours=8))
# 冻结钟：本地（上海）2027-01-05 12:00:00，即 04:00Z。所有跨日请求按本地日历对齐。
FROZEN_NOW = datetime(2027, 1, 5, 12, 0, 0, tzinfo=_SH)
FROZEN_NOW_MS = int(FROZEN_NOW.timestamp() * 1000)
FROZEN_LOCAL_ISO = "2027-01-05T12:00:00"


def _ms(local_dt):
    """本地（上海）墙上钟 → epoch 毫秒。"""
    return int(local_dt.replace(tzinfo=_SH).timestamp() * 1000)


TODAY_0915 = _ms(datetime(2027, 1, 5, 9, 15, 0))
TODAY_1030 = _ms(datetime(2027, 1, 5, 10, 30, 0))
TODAY_1105 = _ms(datetime(2027, 1, 5, 11, 5, 0))
YESTERDAY_1840 = _ms(datetime(2027, 1, 4, 18, 40, 0))
YESTERDAY_0800 = _ms(datetime(2027, 1, 4, 8, 0, 0))

FAKE_SECRET = "FAKE-TOKEN-DO-NOT-USE"

# 心跳等易变键前缀：夹具与差分都不铺、不比（每实例心跳随时间重写，属预期漂移）。
HEARTBEAT_KEY_PREFIXES = ("zusage3.instHB.",)

# session_id 一律 session_＋长串（tests.md §4：短前缀不能当等值条件）。
SID_ALPHA_1 = "session_a7f3c9d1e5b2048f6a1d3c7e9b0f2a4c6d8e0f2a4b6d8f0a2c4e6b8d0f2a4c"
SID_ALPHA_2 = "session_c2e8b4a0d6f1937e5c3a8b2d7f1e6c0a9b4d8f2e6a0c4d8b2f6e0a4c6e8b0d2"
SID_BETA = "session_9d4f0b8e2a6c1d5e7f9a3b5c7d9e1f3a5b7c9d1e3f5a7b9c1d3e5f7a9b1c3d5"

# 同名不同路径项目：两个项目目录基名都是 alpha-site，project_id 与完整路径不同。
PROJECT_ALPHA_1 = ("proj-alpha-1", "/home/dev/alpha/site")
PROJECT_ALPHA_2 = ("proj-alpha-2", "/work/team/alpha/site")
PROJECT_BETA = ("proj-beta", "/home/dev/beta")

DB_SCHEMA = """
create table session (id text primary key, title text, parent_id text, project_id text,
  directory text, time_created integer, summary_additions integer, summary_deletions integer,
  summary_files integer);
create table model_usage (id text primary key, session_id text, turn_id text, query_source text,
  agent text, provider_id text, model_id text, status text, started_at integer, first_token_at integer,
  completed_at integer, duration_ms integer, time_to_first_token_ms integer, input_tokens integer,
  output_tokens integer, reasoning_tokens integer, cache_read_input_tokens integer,
  cache_creation_input_tokens integer, computed_total_tokens integer, tool_call_count integer,
  retry_count integer, context_exceeded integer);
create table turn_usage (session_id text, turn_id text, status text, model_request_count integer,
  model_retry_count integer, tool_call_count integer, tool_error_count integer, input_tokens integer,
  output_tokens integer, reasoning_tokens integer, cache_read_input_tokens integer,
  cache_creation_input_tokens integer, computed_total_tokens integer, duration_ms integer,
  time_to_first_token_ms integer);
create table tool_usage (session_id text, tool_name text, status text, duration_ms integer);
"""

SESSIONS = [
    (SID_ALPHA_1, "alpha-site", None, PROJECT_ALPHA_1[0], PROJECT_ALPHA_1[1],
     YESTERDAY_1840, 120, 30, 4),
    (SID_ALPHA_2, "alpha-site", None, PROJECT_ALPHA_2[0], PROJECT_ALPHA_2[1],
     TODAY_0915, 5, 1, 1),
    (SID_BETA, "beta", None, PROJECT_BETA[0], PROJECT_BETA[1],
     YESTERDAY_0800, 40, 10, 2),
]

# 请求完成才一次性 INSERT（真实口径）：status='completed'、started_at 毫秒、compact 行带 query_source='compact'。
MODEL_USAGE = [
    ("mu-r1", SID_ALPHA_1, "turn-1", "main_turn", "build", "account:fake-plan", "glm-4.7", "completed",
     TODAY_0915, TODAY_0915 + 890, TODAY_0915 + 45678, 45678, 890, 12345, 2345, 678, 12000, 300, 15323, 3, 0, 0),
    ("mu-r2", SID_ALPHA_1, "turn-2", "main_turn", "build", "account:fake-plan", "claude-fake-sonnet", "completed",
     TODAY_1030, TODAY_1030 + 500, TODAY_1030 + 30000, 30000, 500, 8000, 1500, 200, 40000, 100, 9800, 1, 0, 0),
    ("mu-r3", SID_ALPHA_1, "turn-3", "compact", "build", "account:fake-plan", "glm-4.7", "completed",
     TODAY_1105, TODAY_1105 + 300, TODAY_1105 + 9000, 9000, 300, 900, 100, 0, 2000, 50, 1050, 0, 0, 0),
    ("mu-r4", SID_ALPHA_1, "turn-0", "main_turn", "build", "account:fake-plan", "glm-4.7", "completed",
     YESTERDAY_1840, YESTERDAY_1840 + 700, YESTERDAY_1840 + 50000, 50000, 700, 20000, 3000, 900, 15000, 400, 23900, 2, 1, 0),
    ("mu-r5", SID_ALPHA_2, "turn-1", "main_turn", "build", "account:fake-plan", "claude-fake-sonnet", "completed",
     TODAY_1105, TODAY_1105 + 450, TODAY_1105 + 22000, 22000, 450, 5000, 800, 100, 30000, 80, 5980, 1, 0, 0),
    ("mu-r6", SID_BETA, "turn-1", "main_turn", "build", "account:fake-plan", "glm-4.7", "completed",
     YESTERDAY_0800, YESTERDAY_0800 + 600, YESTERDAY_0800 + 33000, 33000, 600, 7000, 1200, 300, 9000, 200, 8500, 2, 0, 0),
]

TURN_USAGE = [
    (SID_ALPHA_1, "turn-1", "completed", 1, 0, 3, 0, 12345, 2345, 678, 12000, 300, 15323, 45678, 890),
    (SID_ALPHA_1, "turn-2", "completed", 1, 0, 1, 0, 8000, 1500, 200, 40000, 100, 9800, 30000, 500),
    (SID_ALPHA_1, "turn-0", "completed", 1, 1, 2, 1, 20000, 3000, 900, 15000, 400, 23900, 50000, 700),
]

TOOL_USAGE = [
    (SID_ALPHA_1, "Read", "completed", 120),
    (SID_ALPHA_1, "Read", "completed", 95),
    (SID_ALPHA_1, "Bash", "completed", 2400),
    (SID_ALPHA_1, "Bash", "error", 300),
]

RUNTIME_CONFIG = {
    "lang": "zh",
    "poll_ms": 2000,
    "context_window": 128000,
    "quota_enabled": False,            # 额度关闭：显式 false（缺字段是开，只有显式 false 才关）
    "quota_detail_tool": False,
    "quota_detail_retention_days": 90,
    "reset_badge_enabled": False,
    "heal_second_jump_enabled": False,
    "raxboxFuture": {"x": 1, "note": "unknown-key-compat-probe"},   # 未知配置键：升级后必须原样保留
    "renameProbeList": ["假", "值"],
}

SECOND_HOP_CONFIG = {
    "lang": "zh",
    "raxboxFuture": {"x": 1, "note": "unknown-key-compat-probe"},
    "hosts": {"zcode": {"label": "主工作机"}},   # 不带 db_path：用量库走四级链落默认
}

PLUGIN_UPDATE_STATE = {
    "checkedAt": FROZEN_NOW_MS,
    "pendingSync": False,
    "repoMigration": {"from": "ByteRax/zcode-token-usage-statusbar", "to": "ByteRax/RaxBox",
                      "at": FROZEN_NOW_MS},   # 已存在的迁移记录：updater 状态形状（plugin-updater.cjs:182-193）
}

# zusage3.* 持久偏好快照（localStorage 是字符串形状）；手动排序 zusage3.barOrder 在列。
# 心跳键（HEARTBEAT_KEY_PREFIXES）刻意不铺。
RENDERER_PREFS = {
    "zusage3.lang": "zh",
    "zusage3.show": '{"speed":true,"tokens":true,"context":true,"quota":false}',
    "zusage3.barOrder": '["speed","tokens","context","quota","git"]',
    "zusage3.barJust": "left",
    "zusage3.theme": '"aurora-fake"',
    "zusage3.themeLink": "1",
    "zusage3.themePolicy": "installed",
    "zusage3.density": "cozy",
    "zusage3.cnNum": "1",
    "zusage3.cost": "1",
    "zusage3.quotaDisplay": "percent",
    "zusage3.quotaSourceMode": "auto",
    "zusage3.quotaBarOn": "0",
    "zusage3.mascotEnabled": "1",
    "zusage3.mascotMode": "dock",
    "zusage3.petFun": '{"mood":"happy","pose":"sit"}',
    "zusage3.sysmonCfg": '{"interval":3}',
    "zusage3.autoCompact": "1",
    "zusage3.updSeen": "1.5.44",
}

PET_INDEX = {
    "v": 1,
    "pets": [{"key": "pet-whiskers-fake", "gen": 1, "name": "Whiskers（假伙伴）", "at": FROZEN_NOW_MS}],
}
PET_CONFIG = {"active": "pet-whiskers-fake", "enabled": True, "opacity": 0.9}
PET_COMPANION = {
    "v": 2,
    "pets": {"pet-whiskers-fake": {"personaPreset": "default", "personaText": "", "state": {"mood": "happy", "pose": "sit"}}},
}

THEME_CATALOG = {
    "v": 1,
    "themes": [{"id": "aurora-fake", "version": "1.0.0", "name": "Aurora（假主题）"}],
}
THEME_LOCK_DIGEST = "9f1a3c5e7b9d1f3a5c7e9b1d3f5a7c9e1b3d5f7a9c1e3b5d7f9a1c3e5b7d9f1a"
THEME_LOCK = {
    "v": 1, "themeId": "aurora-fake", "lockDigest": THEME_LOCK_DIGEST, "at": FROZEN_NOW_MS,
    "settings": {"accent": "#5b8def"},
    "projected": {"cssVars": {"--zx-accent": "#5b8def"}},
}
THEME_CSS = "/* 假主题样式（合成样本，不含真实内容） */\nbody { --zx-accent: #5b8def; }\n"


def _write_json(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def build_usage_db(path):
    """按 docs/rules/tests.md §4 真实口径一次性铺宿主会话库。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(str(path))
    try:
        con.executescript(DB_SCHEMA)
        con.executemany("insert into session values (?,?,?,?,?,?,?,?,?)", SESSIONS)
        con.executemany("insert into model_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", MODEL_USAGE)
        con.executemany("insert into turn_usage values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", TURN_USAGE)
        con.executemany("insert into tool_usage values (?,?,?,?)", TOOL_USAGE)
        con.commit()
    finally:
        con.close()
    return path


def build_sample(dest):
    """在 dest 下铺完整合成样本，返回样本根目录 Path。dest 应是全新空目录。"""
    dest = Path(dest)
    home = dest / "home"
    runtime = dest / "runtime"
    theme_root = dest / "userData" / "raxbox-theme"

    # 1) 宿主会话库 + 宿主 CLI 配置（无 sessionDbPath：四级链落默认库）
    build_usage_db(home / ".zcode" / "cli" / "db" / "db.sqlite")
    _write_json(home / ".zcode" / "cli" / "config.json", {"theme": "dark"})

    # 2) 桌面伙伴（pet-library.cjs 存储形状：index.json / config.json / companion-config-v2.json / packages/）
    _write_json(home / ".zcode" / "zusage-pets" / "index.json", PET_INDEX)
    _write_json(home / ".zcode" / "zusage-pets" / "config.json", PET_CONFIG)
    _write_json(home / ".zcode" / "zusage-pets" / "companion-config-v2.json", PET_COMPANION)
    atlas = home / ".zcode" / "zusage-pets" / "packages" / "pet-whiskers-fake" / "gen-1" / "atlas.json"
    _write_json(atlas, {"v": 1, "frames": 4, "fps": 8, "note": "合成素材"})

    # 3) 第二跳配置 + req-capture 占位
    _write_json(home / ".zcode" / "zcode-token-usage-statusbar" / "config.json", SECOND_HOP_CONFIG)
    keep = home / ".zcode" / "zcode-token-usage-statusbar" / "req-capture" / ".keep"
    keep.parent.mkdir(parents=True, exist_ok=True)
    keep.write_text("合成样本占位\n", encoding="utf-8")

    # 4) 旧主题（inject-main.cjs:4489 根形状：catalog + locks/<digest>.json + assets/<id>/…）
    _write_json(theme_root / "catalog.json", THEME_CATALOG)
    _write_json(theme_root / "locks" / (THEME_LOCK_DIGEST + ".json"), THEME_LOCK)
    _write_json(theme_root / "assets" / "aurora-fake" / "theme.json",
                {"id": "aurora-fake", "version": "1.0.0", "entry": "theme.css"})
    css = theme_root / "assets" / "aurora-fake" / "theme.css"
    css.parent.mkdir(parents=True, exist_ok=True)
    css.write_text(THEME_CSS, encoding="utf-8")

    # 5) 运行目录内容源：主配置（额度关闭＋未知键）、假密钥（0600）、迁移记录
    _write_json(runtime / "config.json", RUNTIME_CONFIG)
    secrets = runtime / "quota-secrets.json"
    secrets.write_text(json.dumps({"token": FAKE_SECRET}, ensure_ascii=False) + "\n", encoding="utf-8")
    os.chmod(secrets, 0o600)
    _write_json(runtime / "plugin-update.json", PLUGIN_UPDATE_STATE)

    # 6) 渲染端 zusage3.* 持久偏好快照
    _write_json(dest / "renderer-prefs.json", RENDERER_PREFS)

    # 7) 元数据（冻结钟／时区／场景说明）
    _write_json(dest / "meta.json", {
        "schema": 1,
        "tz": TZ_NAME,
        "fixed_now_local": FROZEN_LOCAL_ISO,
        "fixed_now_ms": FROZEN_NOW_MS,
        "fake_secret": FAKE_SECRET,
        "scenarios": ["old-theme", "desktop-pet", "manual-bar-order", "quota-off", "unknown-config-keys",
                      "fake-secrets-0600", "same-name-different-path-projects", "cross-day-requests",
                      "existing-repo-migration"],
        "heartbeat_key_prefixes_excluded": list(HEARTBEAT_KEY_PREFIXES),
    })
    return dest


if __name__ == "__main__":
    import sys
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("rename-sample")
    print(build_sample(target))
