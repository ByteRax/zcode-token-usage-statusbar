#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""内置模型价表同步（维护脚本，手动运行，无 CI 定时）。

从 models.dev api.json 增量同步官方渠道文本模型四价进 token_pricing.py 的
PRICING 生成段：新值覆盖同键、models.dev 未覆盖的既有条目原样保留（手工补充
不丢失）、新键追加；全程键序排序保证可 diff。高速变体（*-highspeed，通常只
在 coding-plan 通道且 cost 全 0——套餐内含无牌价）按同厂基础模型派生牌价。
人工纠错写进 OVERRIDES 后重跑本脚本。

用法：
    python3 scripts/sync_token_pricing.py                 # 在线拉 models.dev
    python3 scripts/sync_token_pricing.py --from api.json # 离线用已下载文件
"""
import json
import re
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import token_pricing as tp   # noqa: E402

# 人工纠错（键为 token_pricing 表内小写全限定名）：优先级最高，重跑不丢
OVERRIDES = {
    # R4 Coder 中转（https://r4.codes/docs/models，GET /v1/models，2026-11-17 实取）。
    # 该三档不在 models.dev 官方渠道目录内；slug 为 r4 自有分档，价格按接口返回的
    # USD/百万 token 四价原样落表。上游目录未来收录同名 slug 时 official 键优先（裸名
    # 匹配按 provider 字典序取 deepseek/... 而非 r4/...）。
    "r4/deepseek-v4.1-flash": {"cache_read": 0.003, "cache_write": 0.0, "input": 0.15, "output": 0.6},
    "r4/deepseek-v4.1-flash-fast": {"cache_read": 0.06, "cache_write": 0.0, "input": 1.2, "output": 6.0},
    "r4/deepseek-v4.1-flash-ultrafast": {"cache_read": 0.072, "cache_write": 0.0, "input": 3.6, "output": 14.4},
    # 腾讯混元 Hy4.1 flash：models.dev 腾讯渠道只挂 hy4-flash 未单列 4.1；官方公告
    # 与 hy4-flash 同价（¥0.5/¥2、缓存命中 ¥0.02 每百万，2026-12-29 官方页与
    # tencentcloud.com 价目表）。键用中转目录通行的 "tencent/" 厂商前缀，
    # 裸名 hy4.1-flash 精确命中；未收录时落 DEFAULT_RATES（$1/$5），对 flash 档
    # 高估 14～18 倍（issue #1102）。
    "tencent/hy4.1-flash": {"cache_read": 0.003, "cache_write": 0.0, "input": 0.07, "output": 0.281},
    # 腾讯 hy-mt2 翻译系：models.dev 腾讯渠道未收录（tokenhub 只挂 hy-mt3），价按官方
    # 价目表（tencentcloud.com，2026-12-29 实读：Lite 0.044/0.177，Plus=Pro 0.074/0.295，
    # 无缓存计费列）；中转目录（openrouter/kilo/vercel 等 8 渠道）与官方一致。
    "tencent/hy-mt2-lite": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.044, "output": 0.177},
    "tencent/hy-mt2-plus": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.074, "output": 0.295},
    "tencent/hy-mt2-pro": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.074, "output": 0.295},
    # xAI 无日期拼写（官方渠道只挂 -0309 日期版，点划/日期变体由 lookup 归一层兜）：
    # grok-4-fast-* 与 grok-4.20-* 系在 302ai/helicone/poe/edenai、kilo/vercel/oci/
    # google-vertex 等 ≥4 渠道价完全一致（2026-12-29 快照实读）。
    "xai/grok-4-fast-reasoning": {"cache_read": 0.05, "cache_write": 0.0, "input": 0.2, "output": 0.5},
    "xai/grok-4-fast-non-reasoning": {"cache_read": 0.05, "cache_write": 0.0, "input": 0.2, "output": 0.5},
    "xai/grok-4.20-reasoning": {"cache_read": 0.2, "cache_write": 0.0, "input": 1.25, "output": 2.5},
    "xai/grok-4.20-non-reasoning": {"cache_read": 0.2, "cache_write": 0.0, "input": 1.25, "output": 2.5},
    "xai/grok-4.20-multi-agent": {"cache_read": 0.2, "cache_write": 0.0, "input": 1.25, "output": 2.5},
    # Kimi Code 会员内含模型（≈K2.8 Preview，API 不零售、会员内边际价 0；magpie 侧
    # 有意不定价，本表按免费档记 0，与 glm-*-flash 免费条目同口径）
    "moonshotai/kimi-for-coding": {"cache_read": 0.0, "cache_write": 0.0, "input": 0.0, "output": 0.0},
}

BEGIN_MARK = "# BEGIN PRICING DATA"
END_MARK = "# END PRICING DATA"
TARGET = ROOT / "token_pricing.py"


def fetch_models_dev():
    req = urllib.request.Request(
        tp.PRICING_URL, headers={"User-Agent": "zcode-token-usage-statusbar-pricing-sync/1"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        if resp.status != 200:
            raise SystemExit(f"models.dev http {resp.status}")
        return json.loads(resp.read().decode("utf-8", "replace"))


def derive_highspeed(table, models_dev):
    """*-highspeed 变体若 models.dev 任意通道存在（多为 coding-plan 全 0 条目）而
    官方基础渠道缺失，按同厂基础模型牌价派生；基础模型也没有则不造条目。"""
    hs_names = set()
    for pdata in (models_dev or {}).values():
        if not isinstance(pdata, dict):
            continue
        for mid in (pdata.get("models") or {}):
            m = str(mid).lower()
            if m.endswith("-highspeed"):
                hs_names.add(m)
    derived = {}
    for m in sorted(hs_names):
        base = m[: -len("-highspeed")]
        for prov in sorted(tp.OFFICIAL_PROVIDERS):
            if prov + "/" + m in table or prov + "/" + base not in table:
                continue
            rates = table[prov + "/" + base]
            if rates["input"] == 0 and rates["output"] == 0:
                continue   # 基础渠道也免费（如 flash 免费档），无需派生
            derived[prov + "/" + m] = dict(rates)
    return derived


def emit_segment(table):
    lines = ["PRICING = {"]
    for key in sorted(table):
        lines.append(" %s: %s," % (json.dumps(key, ensure_ascii=False),
                                   json.dumps(table[key], sort_keys=True)))
    lines.append("}")
    meta = {
        "count": len(table),
        "note": "models.dev 官方渠道增量同步；人工纠错与非 models.dev 来源（腾讯官方价目、"
                "xAI 跨渠道、kimi-for-coding 免费档）走脚本 OVERRIDES；上游渠道清零不覆盖非零旧值"
                "（merge_zero_guard）；*-highspeed 按同厂基础模型派生牌价；R4 Coder 中转价按"
                " GET /v1/models 补充（2026-11-17）",
        "source": tp.PRICING_URL,
        "synced_at": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
    }
    lines.append("PRICING_META = " + json.dumps(meta, ensure_ascii=False, sort_keys=True))
    return lines


def rewrite_file(table):
    text = TARGET.read_text(encoding="utf-8")
    lines = text.splitlines()
    begin = end = None
    for i, ln in enumerate(lines):
        if BEGIN_MARK in ln:
            begin = i
        elif END_MARK in ln and begin is not None:
            end = i
            break
    if begin is None or end is None or end <= begin:
        raise SystemExit("token_pricing.py 缺少 PRICING DATA 生成段标记")
    out = lines[: begin + 1] + emit_segment(table) + lines[end:]
    TARGET.write_text("\n".join(out) + ("\n" if text.endswith("\n") else ""), encoding="utf-8")


def merge_zero_guard(old, fresh):
    """零价保护：旧值非零而新值全零的键不覆盖（models.dev 渠道侧偶发整渠道清零，
    如 2026-12 的 cohere；静默覆盖会把估价错成 ¥0）。返回 (合并表, 保留旧值的键表)。"""
    table = dict(old)
    zero_kept = []
    for k, v in fresh.items():
        was = old.get(k)
        if was is not None and (was["input"] or was["output"]) and not (v["input"] or v["output"]):
            zero_kept.append(k)
            continue
        table[k] = v
    return table, zero_kept


def warn_canonical_collisions(table):
    """归一碰撞告警：同渠道键经拼写归一（剥日期/点划折叠）后同键且价差 >10%
    时打印出来（exact 级会静默取表序首个，如 doubao 相邻日期快照），供人工
    核对后转 OVERRIDES。跨渠道同名不同价属 _pick 分管语义，不在本告警面。"""
    seen = {}
    warned = set()
    for k in sorted(table):
        p, _, m = k.partition("/")
        ck = p + "/" + tp._canonical(m)
        group = seen.setdefault(ck, [])
        for other in group:   # 两两比对：锚定首键会漏链式漂移（1.00/0.92/1.10）
            a, b = table[other], table[k]
            for dim in ("input", "output"):
                hi = max(a[dim], b[dim])
                if hi and abs(a[dim] - b[dim]) / hi > 0.10:
                    if ck not in warned:
                        warned.add(ck)
                        print("  !", ck, "归一碰撞价差>10%:", other, "->", k, a[dim], b[dim])
                    break
        group.append(k)


def main():
    argv = sys.argv[1:]
    if argv and argv[0] == "--from":
        if len(argv) < 2:
            raise SystemExit("--from 需要文件参数")
        data = json.loads(Path(argv[1]).read_text(encoding="utf-8"))
        src = argv[1]
    else:
        data = fetch_models_dev()
        src = tp.PRICING_URL

    fresh = tp.convert_models_dev(data)
    old = dict(tp.PRICING)
    table, zero_kept = merge_zero_guard(old, fresh)
    table.update(derive_highspeed(fresh, data))
    table.update(OVERRIDES)
    warn_canonical_collisions(table)

    added = sorted(set(table) - set(old))
    changed = sorted(k for k in set(table) & set(old) if table[k] != old[k])
    rewrite_file(table)
    print(f"同步完成（来源 {src}）：共 {len(table)} 条，"
          f"新增 {len(added)}，更新 {len(changed)}，保留手工/既有 {len(table) - len(added) - len(changed)}")
    for k in added:
        print("  +", k, table[k])
    for k in changed:
        print("  ~", k, old[k], "->", table[k])
    for k in zero_kept:
        print("  !", k, "上游清零，保留旧值", table[k])
    if added or changed or zero_kept:
        print("请复查上方明细后提交。")

    # 生成段语法自检：子进程重导入并抽查
    import subprocess
    code = (
        "import sys; sys.path.insert(0, %r); import token_pricing as tp;"
        "assert len(tp.PRICING) == tp.PRICING_META['count'] > 0, tp.PRICING_META;"
        "assert tp.lookup('GLM-5.3-FlashX', 'account:bigmodel-individual-coding-plan')['input'] > 0;"
        "assert tp.lookup('GLM-5.3-Highspeed', 'account:zai-start-plan')['input'] > 0;"
        "assert tp.lookup('claude-opus-5-5')['output'] > 0;"
        "print('self-check ok', tp.PRICING_META['count'])" % str(ROOT))
    r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True)
    if r.returncode != 0:
        raise SystemExit("生成段自检失败：\n" + r.stderr)
    print(r.stdout.strip())


if __name__ == "__main__":
    main()
