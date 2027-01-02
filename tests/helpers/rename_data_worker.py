# -*- coding: utf-8 -*-
"""A03 差分 worker：在被驱动复制出的 stage 目录里以 python3 -I 运行。

职责（每棵树一次）：
  1. 把本 stage 目录加入 sys.path（-I 隔离模式不会自动加），加载该树的真实 zusage.py；
  2. 冻结钟：按 --now（本地墙上钟，配 TZ=Asia/Shanghai）冻结 time.time 与 datetime.datetime／
     zusage.datetime——两棵树共用同一冻结值，时间不再是差分变量；
  3. 关掉价表后台刷新（真实联网），其余一切走树内真实代码；
  4. 跑 CLI 入口 `zusage.py json`（四卡与全部统计都在这一帧里）与 `host`，
     连同生效配置、两跳配置、解析出的库路径一起写成 JSON（--out）。

任何异常都写 {"error": …} 并退出 3，让驱动把失败当差异证据而不是崩溃。
"""
import argparse
import contextlib
import datetime as _dt
import io
import json
import os
import sys
import traceback
from pathlib import Path

try:
    from zoneinfo import ZoneInfo
    SHANGHAI = ZoneInfo("Asia/Shanghai")
except Exception:   # Windows 无系统 tzdata 时按固定 +08:00（上海无夏令时，冻结钟等价）
    from datetime import timedelta, timezone
    SHANGHAI = timezone(timedelta(hours=8), "Asia/Shanghai")


class FrozenDateTime(_dt.datetime):
    """冻结的 datetime：now()/today() 返回固定本地时刻；其余行为与 datetime 一致。"""

    _frozen_local = None   # naive 本地时刻（TZ 已由驱动设为样本时区）

    @classmethod
    def now(cls, tz=None):
        if tz is not None:
            return cls._frozen_local.replace(tzinfo=SHANGHAI).astimezone(tz)
        return cls._frozen_local

    @classmethod
    def today(cls):
        return cls._frozen_local


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--stage", required=True)
    ap.add_argument("--home", required=True)
    ap.add_argument("--now", required=True, help="冻结钟：本地（样本时区）ISO 墙上钟")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    result = {}
    try:
        stage = Path(args.stage).resolve()
        if str(stage) not in sys.path:
            sys.path.insert(0, str(stage))

        frozen_local = _dt.datetime.fromisoformat(args.now)
        frozen_ms = int(frozen_local.replace(tzinfo=SHANGHAI).timestamp() * 1000)
        FrozenDateTime._frozen_local = frozen_local
        _dt.datetime = FrozenDateTime          # 覆盖 from datetime import datetime 的局部导入
        import time as _time
        _time.time = lambda: frozen_ms / 1000.0

        import zusage

        zusage.datetime = FrozenDateTime       # 模块级 from-import 的再绑定
        if zusage._pricing is not None:
            zusage._pricing.start_refresh = lambda *a, **k: None   # 差分不出网：价表用内置默认

        buf_json, buf_host = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(buf_json):
            code_json = zusage.main(["json"])
        with contextlib.redirect_stdout(buf_host):
            code_host = zusage.main(["host"])
        snapshot = json.loads(buf_json.getvalue())

        result = {
            "exit": {"json": code_json, "host": code_host},
            "snapshot": snapshot,
            "host_line": buf_host.getvalue(),
            "effective_config": json.loads(json.dumps(zusage.load_config())),   # 纯 JSON 化
            "host_config": zusage.host_config(),
            "lang": zusage._load_lang(),
            "paths": {
                "db_path_module": str(zusage.DB_PATH),
                "zcode_db_path": str(zusage.zcode_db_path()),
                "workbuddy_db_path": str(zusage.workbuddy_db_path()),
                "resolved_db_path": str(zusage.resolve_db_path()),
                "host": zusage.resolve_host(),
                "req_capture": str(Path.home() / ".zcode" / "zcode-token-usage-statusbar" / "req-capture"),
            },
            "frozen_now_ms": frozen_ms,
        }
    except Exception:
        result = {"error": traceback.format_exc()}
        Path(args.out).write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
        return 3
    Path(args.out).write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
