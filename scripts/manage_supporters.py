#!/usr/bin/env python3
"""维护者鸣谢名单 CLI：本地编辑与校验公开支持者快照（supporters.json）。

仅维护者本机工具，不随插件分发、不联网、不 push（快照字段白名单：基 4 键
id/anonymous/name/month＋可选 avatar/amount，多余输入一律报错）。真实名单
必须逐人获得公开授权后才可加入：先私下确认展示名、是否匿名、是否公开支持
月份与金额（v912 起金额经逐人确认后可入库展示）；未授权不入名单，匿名条目
name/month 全 null 且不带 avatar/amount；授权话术全文见
specs/supporters.md「隐私与授权」一节。schema 与版本链规则同见该规格「数据
契约」；发布流程（prepare 产出候选 → 人工复核 → 手动提交 supporters-data
分支）见同文件「维护者运营」。

写操作纪律：所有变更先在内存构造结果对象并完整校验（含 revision 链规则），
校验失败不落盘；落盘走 tmp+rename 原子替换。时钟全部走可注入参数（main 的
now），测试固定时钟防午夜/时区翻转假红。
"""
import argparse
import datetime as dt
import json
import math
import os
from pathlib import Path
import re
import sys
import tempfile
import unicodedata
import uuid

MAX_BYTES = 256 * 1024
MAX_ROWS = 1000
MAX_NAME = 48  # 码点数，不是 UTF-16 单元
MAX_SAFE = 9007199254740991
UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
STAMP_RE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z")
MONTH_RE = re.compile(r"[0-9]{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12][0-9]|3[01]))?")
def real_calendar_day(stamp):
    """v691：YYYY-MM-DD 形态须真实日历（2 月 30 拒）。已过 MONTH_RE 的串才进来。
    非 real 日历返回 False 而非抛裸 ValueError（与 JS 校验器异常面一致，R1 发现 3）。"""
    try:
        y, mo, d = int(stamp[:4]), int(stamp[5:7]), int(stamp[8:10])
        back = dt.date(y, mo, d)
    except ValueError:
        return False
    return back.year == y and back.month == mo and back.day == d
ROOT_KEYS = {"schemaVersion", "revision", "updatedAt", "supporters"}
ROW_KEYS = {"id", "anonymous", "name", "month"}
AVATAR_URL_RE = re.compile(
    r"https://raw\.githubusercontent\.com/ByteRax/(?:zcode-token-usage-statusbar|RaxBox)/supporters-data/assets/"
    r"[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.webp")
ROW_KEY_ORDER = ("id", "anonymous", "name", "month", "avatar", "amount")   # avatar（v690）/amount（v912）可选：无则该键不写出
AMOUNT_MAX = 1000000   # 金额上界（元）：展示字段不做账本，防手滑多敲零
# 名字禁 Cc/Cf/Cs/Zl/Zp，豁免 U+200D ZWJ（emoji 合成序列合法）。
FORBIDDEN_CATEGORIES = ("Cc", "Cf", "Cs", "Zl", "Zp")
ZWJ = "\u200d"


class SupportersError(ValueError):
    """校验/操作失败；消息只给原因类别，不回显输入内容。"""


def require(condition, message):
    if not condition:
        raise SupportersError(message)


def unique(pairs):
    obj = {}
    for key, value in pairs:
        require(key not in obj, "duplicate JSON key")
        obj[key] = value
    return obj


def reject_constant(value):
    raise SupportersError("non-finite JSON number")


def utc_stamp(now=None):
    moment = now or dt.datetime.now(dt.timezone.utc)
    require(moment.tzinfo is not None, "clock must be timezone-aware")
    return moment.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def load_snapshot(path):
    """读快照：256KiB 上限、UTF-8、重复键与非有限数直接拒（错误不回显内容）。"""
    path = Path(path)
    require(not path.is_symlink() and path.is_file(), "not a readable snapshot file")
    with path.open('rb') as stream:
        raw = stream.read(256 * 1024 + 1)   # 截断读：超限大文件不全量进内存（A7 审查，参考实现同款）
    require(len(raw) <= MAX_BYTES, "snapshot exceeds 256 KiB")
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise SupportersError("snapshot is not valid UTF-8") from None
    try:
        return json.loads(text, object_pairs_hook=unique, parse_constant=reject_constant)
    except json.JSONDecodeError:
        raise SupportersError("snapshot is not valid JSON") from None


def check_name(name):
    require(isinstance(name, str) and 1 <= len(name) <= MAX_NAME and name == name.strip(),
            "invalid supporter name (length or surrounding whitespace)")
    require(unicodedata.normalize("NFC", name) == name, "supporter name must be NFC")
    for char in name:
        require(char not in "<>" and (unicodedata.category(char) not in FORBIDDEN_CATEGORIES
                                      or char == ZWJ),
                "forbidden character in supporter name")


def clean_name(value):
    """CLI 入口名归一：NFC 归一并去首尾空白，再按全部语义规则校验。"""
    require(isinstance(value, str), "invalid supporter name (length or surrounding whitespace)")
    name = unicodedata.normalize("NFC", value).strip()
    check_name(name)
    return name


def check_amount(amount):
    """入库形态：正数、≤AMOUNT_MAX、至多 2 位小数；bool 不是数（JSON true/false 拒）。"""
    require(type(amount) in (int, float) and math.isfinite(amount), "invalid amount")
    require(0 < amount <= AMOUNT_MAX, "invalid amount")
    require(round(amount, 2) == amount, "invalid amount")


def parse_amount(value):
    """CLI 入口金额归一：十进制串转数，整数值存 int（写盘字节稳定）。"""
    try:
        amount = float(value)
    except (TypeError, ValueError):
        raise SupportersError("invalid amount") from None
    check_amount(amount)
    return int(amount) if amount == int(amount) else amount


def canonical_uuid(value=None):
    """缺省自动 uuid4；传入值必须 UUIDv4，返回小写规范形。"""
    if value is None:
        return str(uuid.uuid4())
    try:
        parsed = uuid.UUID(value)
    except (ValueError, AttributeError, TypeError):
        raise SupportersError("supporter id must be a UUIDv4") from None
    require(parsed.version == 4, "supporter id must be a UUIDv4")
    return str(parsed)


def canonical(data):
    """按 schema 键序重建（根 4 键、行 4 键），保证写盘字节形态稳定。"""
    return {
        "schemaVersion": data["schemaVersion"],
        "revision": data["revision"],
        "updatedAt": data["updatedAt"],
        "supporters": [{key: row[key] for key in ROW_KEY_ORDER if key in row} for row in data["supporters"]],
    }


def validate(data, previous=None, now=None):
    """完整语义校验 + 版本链对拍，返回公开条目数；失败抛 SupportersError。"""
    now = now or dt.datetime.now(dt.timezone.utc)
    require(isinstance(data, dict) and set(data) == ROOT_KEYS, "invalid root fields")
    require(type(data["schemaVersion"]) is int and data["schemaVersion"] == 1,
            "unsupported schemaVersion")
    revision = data["revision"]
    require(type(revision) is int and 0 <= revision <= MAX_SAFE, "invalid revision")
    stamp = data["updatedAt"]
    require(isinstance(stamp, str) and STAMP_RE.fullmatch(stamp), "invalid updatedAt format")
    moment = dt.datetime.strptime(stamp, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc)
    require(moment <= now + dt.timedelta(minutes=5), "updatedAt is in the future")
    rows = data["supporters"]
    require(isinstance(rows, list) and len(rows) <= MAX_ROWS, "invalid supporters list")
    require(revision != 0 or not rows, "revision zero is reserved for the empty seed")
    seen = set()
    for row in rows:
        require(isinstance(row, dict) and set(row) in (ROW_KEYS, ROW_KEYS | {"avatar"},
                ROW_KEYS | {"amount"}, ROW_KEYS | {"avatar", "amount"}),
                "invalid supporter fields")
        entry_id = row["id"]
        require(isinstance(entry_id, str) and UUID_RE.fullmatch(entry_id),
                "invalid supporter id (UUIDv4 required)")
        require(entry_id not in seen, "duplicate supporter id")
        seen.add(entry_id)
        require(type(row["anonymous"]) is bool, "invalid anonymous flag")
        avatar = row.get("avatar")
        require(avatar is None or (isinstance(avatar, str) and AVATAR_URL_RE.fullmatch(avatar)),
                "invalid avatar url")
        amount = row.get("amount")
        if amount is not None:
            check_amount(amount)
        if row["anonymous"]:
            require(row["name"] is None and row["month"] is None,
                    "anonymous record must have null name and month")
            require(avatar is None, "anonymous record must have no avatar")
            require(amount is None, "anonymous record must have no amount")
        else:
            check_name(row["name"])
            month = row["month"]
            if month is not None:
                require(isinstance(month, str) and MONTH_RE.fullmatch(month),
                        "invalid month format")
                require(int(month[:4]) >= 1, "month after updatedAt month")
                # +24h 时区宽容窗（v691.1）：UTC 基准会让东八区维护者当天录不进本地当天；
                # 月形态同用窗的年月（否则每月首日东八早间录不进当月，R1 发现 2）。
                next_day = (dt.datetime.strptime(stamp, "%Y-%m-%dT%H:%M:%SZ")
                            .replace(tzinfo=dt.timezone.utc) + dt.timedelta(hours=24))
                if len(month) == 10:
                    require(real_calendar_day(month), "invalid month format")
                    require(month <= next_day.strftime("%Y-%m-%d"), "month after updatedAt month")
                else:
                    require(month <= next_day.strftime("%Y-%m"), "month after updatedAt month")
    if previous is not None:
        validate(previous, now=now)
        require(revision >= previous["revision"], "revision rollback")
        require(revision != previous["revision"] or data == previous,
                "same revision with different content")
        require(revision == previous["revision"] or stamp >= previous["updatedAt"],
                "updatedAt rollback")
    return len(rows)


def write_atomic(path, data):
    """候选/工作副本统一 tmp+rename 原子落盘；失败清理 tmp、旧文件不动。"""
    path = Path(path)
    text = json.dumps(canonical(data), ensure_ascii=False, indent=2) + "\n"
    handle, tmp_name = tempfile.mkstemp(dir=str(path.parent), prefix=path.name + ".", suffix=".tmp")
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(handle, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(text)
        os.replace(tmp_path, path)
    except BaseException:
        try:
            tmp_path.unlink()
        except OSError:
            pass
        raise


def bump(data, now):
    """变更收尾：revision +1、updatedAt=当前 UTC 秒，完整校验后才允许落盘。"""
    old_revision = data["revision"]
    data["revision"] = old_revision + 1
    data["updatedAt"] = utc_stamp(now)
    validate(data, now=now)
    return old_revision


AVATAR_ASSETS_DIRNAME = "assets"          # 数据分支内头像目录（与 supporters.json 同仓）
AVATAR_EDGE = 128                         # 方形边长（52px 显示的 2x 余量）
AVATAR_QUALITY = 65                       # webp 质量＝Squoosh 0.65 档（libwebp 同源编码器）
AVATAR_URL_PREFIX = ("https://raw.githubusercontent.com/ByteRax/zcode-token-usage-statusbar/"
                     "supporters-data/assets/")


def make_avatar_asset(image_path, assets_dir):
    """头像图 → 居中裁方 → 128×128 → webp q65（Squoosh 同款 libwebp 编码器）。
    Pillow 是本仓唯一 dev 依赖（tests/test_contact_qr_assets 同源）；缺席时给出明确指引。"""
    try:
        from PIL import Image
    except ImportError:
        raise SupportersError("avatar transcoding needs Pillow (pip install pillow) or convert to 128x128 webp manually")
    src = Path(image_path)
    require(src.is_file(), "avatar image not found")
    img = Image.open(str(src)).convert("RGBA")
    side = min(img.size)
    left = (img.width - side) // 2
    top = (img.height - side) // 2
    img = img.crop((left, top, left + side, top + side)).resize((AVATAR_EDGE, AVATAR_EDGE), Image.LANCZOS)
    assets = Path(assets_dir)
    assets.mkdir(parents=True, exist_ok=True)
    stem = re.sub(r"[^0-9A-Za-z._-]", "_", src.stem)[:40] or "avatar"
    out = assets / f"{stem}.webp"
    tmp = out.with_suffix(".webp.tmp")
    img.save(str(tmp), "WEBP", quality=AVATAR_QUALITY, method=6)
    os.replace(str(tmp), str(out))
    return out


def avatar_url_for(name):
    return AVATAR_URL_PREFIX + name


def cmd_init(args, now):
    seed = {"schemaVersion": 1, "revision": 0, "updatedAt": utc_stamp(now), "supporters": []}
    validate(seed, now=now)
    write_atomic(args.out, seed)
    print(f"init: revision 0, updatedAt {seed['updatedAt']}, 0 entries")
    print(f"wrote: {args.out}")


def cmd_add(args, now):
    require(not (args.name is not None and args.anonymous), "anonymous record takes no name")
    data = load_snapshot(args.file)
    row_id = canonical_uuid(args.id)
    require(all(row["id"] != row_id for row in data["supporters"]), "duplicate supporter id")
    if args.anonymous:
        require(args.month is None, "anonymous record takes no month")
        require(args.amount is None, "anonymous record takes no amount")
        row = {"id": row_id, "anonymous": True, "name": None, "month": None}
    else:
        require(args.name is not None, "add requires --name or --anonymous")
        require(args.month is None or MONTH_RE.fullmatch(args.month), "invalid month format")
        row = {"id": row_id, "anonymous": False, "name": clean_name(args.name),
               "month": args.month}
        if args.amount is not None:
            row["amount"] = parse_amount(args.amount)
        if args.avatar is not None:
            assets_dir = args.file.parent / AVATAR_ASSETS_DIRNAME
            asset = make_avatar_asset(args.avatar, assets_dir)
            row["avatar"] = avatar_url_for(asset.name)
            print(f"avatar: {asset} ({asset.stat().st_size} bytes, webp q{AVATAR_QUALITY})")
    old_count = len(data["supporters"])
    data["supporters"].append(row)
    old_revision = bump(data, now)
    write_atomic(args.file, data)
    print(f"add: {old_count} → {old_count + 1} entries; id {row_id[:8]}…; "
          f"revision {old_revision} → {data['revision']}")
    print(f"updatedAt: {data['updatedAt']}")
    print(f"wrote: {args.file}")


def cmd_edit(args, now):
    data = load_snapshot(args.file)
    row_id = canonical_uuid(args.id)
    target = next((row for row in data["supporters"] if row["id"] == row_id), None)
    require(target is not None, "supporter id not found")
    old_count = len(data["supporters"])
    candidate = dict(target)
    if args.anonymous:
        require(args.name is None, "anonymous record takes no name")
        require(args.month is None and not args.month_clear,
                "anonymous record takes no month")
        require(args.amount is None and not args.amount_clear,
                "anonymous record takes no amount")
        candidate.update(anonymous=True, name=None, month=None)
    else:
        candidate["anonymous"] = False
        if args.name is not None:
            candidate["name"] = clean_name(args.name)
        if args.month is not None:
            require(MONTH_RE.fullmatch(args.month), "invalid month format")
            candidate["month"] = args.month
        elif args.month_clear:
            candidate["month"] = None
        if args.amount is not None:
            candidate["amount"] = parse_amount(args.amount)
        elif args.amount_clear:
            candidate["amount"] = None
        if args.avatar is not None:
            assets_dir = args.file.parent / AVATAR_ASSETS_DIRNAME
            asset = make_avatar_asset(args.avatar, assets_dir)
            candidate["avatar"] = avatar_url_for(asset.name)
            print(f"avatar: {asset} ({asset.stat().st_size} bytes, webp q{AVATAR_QUALITY})")
        elif args.avatar_clear:
            candidate["avatar"] = None
    rows = [candidate if row is target else row for row in data["supporters"]]
    require(rows != data["supporters"], "nothing to change")
    data["supporters"] = rows
    old_revision = bump(data, now)
    write_atomic(args.file, data)
    print(f"edit: {old_count} → {old_count} entries; id {row_id[:8]}…; "
          f"revision {old_revision} → {data['revision']}")
    print(f"updatedAt: {data['updatedAt']}")
    print(f"wrote: {args.file}")


def cmd_remove(args, now):
    data = load_snapshot(args.file)
    row_id = canonical_uuid(args.id)
    old_count = len(data["supporters"])
    rows = [row for row in data["supporters"] if row["id"] != row_id]
    require(len(rows) != old_count, "supporter id not found")
    data["supporters"] = rows
    old_revision = bump(data, now)
    write_atomic(args.file, data)
    print(f"remove: {old_count} → {old_count - 1} entries; id {row_id[:8]}…; "
          f"revision {old_revision} → {data['revision']}")
    print(f"updatedAt: {data['updatedAt']}")
    print(f"wrote: {args.file}")


def cmd_validate(args, now):
    try:
        data = load_snapshot(args.snapshot)
        previous = load_snapshot(args.previous) if args.previous else None
        count = validate(data, previous=previous, now=now)
    except SupportersError as error:
        print(f"INVALID: {error}", file=sys.stderr)
        return 1
    except (OSError, ValueError, TypeError, RecursionError, UnicodeError):
        print("INVALID: snapshot not readable or malformed", file=sys.stderr)
        return 1
    print(f"VALID: {count} public entries")
    return 0


def cmd_prepare(args, now):
    data = load_snapshot(args.file)
    count = validate(data, now=now)
    write_atomic(args.out, data)
    print(f"prepare: wrote {args.out}")
    print(f"entries: {count}; revision {data['revision']}; "
          f"next revision: {data['revision'] + 1}; updatedAt {data['updatedAt']}")


def main(argv=None, now=None):
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("init", help="write an empty revision-0 seed workbook")
    p.add_argument("--out", type=Path, required=True)
    p = sub.add_parser("add", help="append one authorized supporter row")
    p.add_argument("--file", type=Path, required=True)
    p.add_argument("--name", help="display name (NFC-normalized, trimmed, <=48 code points)")
    p.add_argument("--anonymous", action="store_true", help="force name/month to null")
    p.add_argument("--month", help="public support month YYYY-MM (optional)")
    p.add_argument("--amount", help="public amount in CNY (optional; >0, <=2 decimals)")
    p.add_argument("--id", help="UUIDv4; defaults to a fresh uuid4")
    p.add_argument("--avatar", help="portrait image (center-cropped to 128x128 webp q65; stored in data-branch assets/)")
    p = sub.add_parser("edit", help="change one row by id")
    p.add_argument("--file", type=Path, required=True)
    p.add_argument("--id", required=True)
    p.add_argument("--name", help="display name (NFC-normalized, trimmed, <=48 code points)")
    p.add_argument("--anonymous", action="store_true", help="force name/month to null")
    p.add_argument("--month", help="public support month YYYY-MM (optional)")
    p.add_argument("--month-clear", action="store_true", help="set month back to null")
    p.add_argument("--amount", help="public amount in CNY (optional; >0, <=2 decimals)")
    p.add_argument("--amount-clear", action="store_true", help="set amount back to null")
    p.add_argument("--avatar", help="portrait image (center-cropped to 128x128 webp q65; stored in data-branch assets/)")
    p.add_argument("--avatar-clear", action="store_true", help="remove the portrait (back to initial-letter avatar)")
    p = sub.add_parser("remove", help="retract one row by id (full-snapshot replace)")
    p.add_argument("--file", type=Path, required=True)
    p.add_argument("--id", required=True)
    p = sub.add_parser("validate", help="full semantic validation, optionally against a previous snapshot")
    p.add_argument("snapshot", type=Path)
    p.add_argument("--previous", type=Path, help="published snapshot to check the revision chain against")
    p = sub.add_parser("prepare", help="validate and atomically write a review candidate snapshot")
    p.add_argument("--file", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        if args.command == "init":
            cmd_init(args, now)
        elif args.command == "add":
            cmd_add(args, now)
        elif args.command == "edit":
            cmd_edit(args, now)
        elif args.command == "remove":
            cmd_remove(args, now)
        elif args.command == "validate":
            return cmd_validate(args, now)
        else:
            cmd_prepare(args, now)
        return 0
    except (SupportersError, OSError, ValueError, TypeError, RecursionError, UnicodeError) as error:
        print(f"manage_supporters: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
