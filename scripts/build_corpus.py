#!/usr/bin/env python3
"""PC4 语料唯一源构建器：docs/pc4/corpus.json → 双端数据分片。

- 渲染端：src/overlay/05-pet-corpus-data.js（拼接进 overlay.js）
- 主进程：src/pet/16-corpus-data.cjs（拼接进 pet-library.cjs）

纪律：
- 零依赖（Python 标准库，3.8+），确定性输出（无时间戳，排序稳定），--check 逐字节比对。
- 构建期校验：id 唯一、配额（contracts 语义注册表 corpusMinima + subtype 下限）、
  规范化（NFKC+casefold+去空白标点）zh/en 全库无精确重复、长度红线（zh≤60 汉字、en≤160）。
  校验失败整构建失败——坏语料不允许进产物。
"""
import argparse
import json
import re
import sys
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "docs" / "pc4" / "corpus.json"
OUT_RENDERER = ROOT / "src" / "overlay" / "05-pet-corpus-data.js"
OUT_MAIN = ROOT / "src" / "pet" / "16-corpus-data.cjs"

CORPUS_VERSION = 1

MINIMA = {"work": 120, "topic": 90, "daily": 90, "meme": 65, "care": 45,
          "weather": 45, "dream": 40, "greeting": 35, "manual": 35, "chat": 35}
SUBTYPE_MIN = {
    "work": {"thinking": 10, "typing": 10, "tool": 10, "subagent": 10,
             "compacting": 10, "success": 10, "error": 10},
    "meme": {m: 5 for m in ("kyun", "omg", "doge", "sike", "worship", "peace",
                            "doubt", "wakuwaku", "smilepain", "ojisan",
                            "deploy", "meeting", "review")},
    "care": {"sedentary": 8, "stalled": 8, "return": 8, "latenight": 8},
    "weather": {w: 5 for w in ("rain", "snow", "thunder", "fog", "frost",
                               "heat", "wind")},
    "topic": {t: 5 for t in ("code", "debug", "test", "review", "deploy", "git",
                             "design", "research", "data", "write", "planning",
                             "general")},
}
FIELDS = ("id", "category", "subtype", "zh", "en", "topics", "personas", "tone", "weight")


def hanzi_count(s):
    return sum(1 for c in s if "\u4e00" <= c <= "\u9fff")


def norm_text(s):
    s = unicodedata.normalize("NFKC", s).casefold()
    return re.sub(r"[\s\W_]+", "", s, flags=re.UNICODE)


def validate(entries):
    errs = []
    ids = [e["id"] for e in entries]
    if len(ids) != len(set(ids)):
        errs.append("duplicate ids")
    zh_seen, en_seen = {}, {}
    counts = {}
    for e in entries:
        cat = e.get("category")
        counts[cat] = counts.get(cat, 0) + 1
        for f in FIELDS:
            if f not in e:
                errs.append("%s missing field %s" % (e.get("id", "?"), f))
        zh_key = norm_text(e.get("zh", ""))
        en_key = norm_text(e.get("en", ""))
        if zh_key and zh_key in zh_seen:
            errs.append("zh duplicate: %s ~ %s" % (zh_seen[zh_key], e["id"]))
        else:
            zh_seen[zh_key] = e["id"]
        if en_key and en_key in en_seen:
            errs.append("en duplicate: %s ~ %s" % (en_seen[en_key], e["id"]))
        else:
            en_seen[en_key] = e["id"]
        if hanzi_count(e.get("zh", "")) > 60:
            errs.append("%s zh >60 hanzi" % e["id"])
        if len(e.get("en", "")) > 160:
            errs.append("%s en >160 chars" % e["id"])
        if not (isinstance(e.get("weight"), int) and 1 <= e["weight"] <= 5):
            errs.append("%s bad weight" % e["id"])
    for cat, minimum in MINIMA.items():
        if counts.get(cat, 0) < minimum:
            errs.append("quota %s: %d < %d" % (cat, counts.get(cat, 0), minimum))
    by_sub = {}
    for e in entries:
        by_sub.setdefault(e["category"], {}).setdefault(e["subtype"], 0)
        by_sub[e["category"]][e["subtype"]] += 1
    for cat, subs in SUBTYPE_MIN.items():
        for sub, minimum in subs.items():
            if by_sub.get(cat, {}).get(sub, 0) < minimum:
                errs.append("quota %s.%s: %d < %d"
                            % (cat, sub, by_sub.get(cat, {}).get(sub, 0), minimum))
    return errs, counts


def compact_rows(entries):
    ordered = sorted(entries, key=lambda e: e["id"])
    rows = []
    for e in ordered:
        rows.append([e["id"], e["category"], e["subtype"], e["zh"], e["en"],
                     e["topics"], e["personas"], e["tone"], e["weight"]])
    return rows


def js_payload(rows):
    return json.dumps(rows, ensure_ascii=False, separators=(",", ":"))


RENDERER_TEMPLATE = """/* PC4 语料数据分片 · 由 scripts/build_corpus.py 从 docs/pc4/corpus.json 生成，勿手改。
 * 紧凑行格式：[id, category, subtype, zh, en, topics[], personas[], tone, weight]；
 * 与主进程副本 src/pet/16-corpus-data.cjs 同一来源（那边只含 chat 类条目），唯一源校验在构建器内。 */
var ZU_PC4_CORPUS = (function () {
  "use strict";
  var RAW = %(payload)s;
  function decode(row) {
    return {
      id: row[0],
      category: row[1],
      subtype: row[2],
      zh: row[3],
      en: row[4],
      topics: row[5],
      personas: row[6],
      tone: row[7],
      weight: row[8]
    };
  }
  var ENTRIES = RAW.map(decode);
  return { version: %(version)s, count: ENTRIES.length, entries: ENTRIES };
})();
"""

MAIN_TEMPLATE = """/* PC4 语料数据（主进程端）· 由 scripts/build_corpus.py 从 docs/pc4/corpus.json 生成，勿手改。
 * 与渲染端 05-pet-corpus-data.js 同源同格式，但只含 category 为 chat 的条目（主进程只有本地聊天选句
 * 消费它）；禁止再内嵌第二份词库。 */
var PC4_CORPUS_DATA = (function () {
  var RAW = %(payload)s;
  function decode(row) {
    return {
      id: row[0],
      category: row[1],
      subtype: row[2],
      zh: row[3],
      en: row[4],
      topics: row[5],
      personas: row[6],
      tone: row[7],
      weight: row[8]
    };
  }
  var ENTRIES = RAW.map(decode);
  return { version: %(version)s, count: ENTRIES.length, entries: ENTRIES };
})();
"""


def build():
    data = json.loads(SRC.read_text(encoding="utf-8"))
    entries = data["entries"]
    errs, counts = validate(entries)
    if errs:
        for e in errs:
            print("CORPUS ERR", e, file=sys.stderr)
        sys.exit(1)
    rows = compact_rows(entries)
    payload = js_payload(rows)
    main_rows = compact_rows([e for e in entries if e.get("category") == "chat"])
    main_payload = js_payload(main_rows)
    OUT_RENDERER.write_text(RENDERER_TEMPLATE % {"payload": payload, "version": CORPUS_VERSION},
                            encoding="utf-8")
    OUT_MAIN.write_text(MAIN_TEMPLATE % {"payload": main_payload, "version": CORPUS_VERSION},
                        encoding="utf-8")
    print("corpus: %d entries -> %s / %d chat entries -> %s" % (
        len(entries), OUT_RENDERER.name, len(main_rows), OUT_MAIN.name))
    print("counts:", json.dumps(counts, ensure_ascii=False, sort_keys=True))


def check():
    data = json.loads(SRC.read_text(encoding="utf-8"))
    entries = data["entries"]
    errs, _counts = validate(entries)
    if errs:
        for e in errs:
            print("CORPUS ERR", e, file=sys.stderr)
        sys.exit(1)
    rows = compact_rows(entries)
    payload = js_payload(rows)
    main_rows = compact_rows([e for e in entries if e.get("category") == "chat"])
    main_payload = js_payload(main_rows)
    for path, template, pl in (
        (OUT_RENDERER, RENDERER_TEMPLATE, payload),
        (OUT_MAIN, MAIN_TEMPLATE, main_payload),
    ):
        expected = template % {"payload": pl, "version": CORPUS_VERSION}
        actual = path.read_text(encoding="utf-8")
        if actual != expected:
            print("CORPUS DRIFT %s（先跑 python3 scripts/build_corpus.py）" % path.name,
                  file=sys.stderr)
            sys.exit(1)
    print("corpus --check OK (%d entries)" % len(entries))


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--check", action="store_true", help="只核对生成物与唯一源一致")
    args = ap.parse_args()
    if args.check:
        check()
    else:
        build()


if __name__ == "__main__":
    main()
