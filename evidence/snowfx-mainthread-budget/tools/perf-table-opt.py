#!/usr/bin/env python3
"""易失：本分支（perf JSON 的 snowfx52r2 标签＝候选）对未改主干（baseline 标签）的对照表，标签写清「主干→优化」。
用法：perf-table-opt.py <perf 目录>"""
import glob, json, os, statistics, sys
d = sys.argv[1]; rows = {}
for f in sorted(glob.glob(os.path.join(d, "*.perf.json"))):
    j = json.load(open(f, encoding="utf-8")); rows.setdefault(j["scene"], {})[j["label"]] = j["perf"]
def pc(a, b): return "%+.0f%%" % ((b - a) / a * 100)
print("| 场景 | 帧数 主干/优化 | 帧间隔 p50 主干→优化 | p95 | p99 | >34ms 帧 主干→优化 | 主线程任务 ms/帧 主干→优化 | 脚本 ms/帧 主干→优化 | 主线程占用 | 场景耗时 p50 主干→优化 | 上传 MB/s |")
print("|---|---|---|---|---|---|---|---|---|---|---|---|")
deltas = []
for s in sorted(rows):
    b, o = rows[s]["baseline"], rows[s]["snowfx52r2"]
    deltas.append((o["cpu"]["taskMsPerFrame"] - b["cpu"]["taskMsPerFrame"]) / b["cpu"]["taskMsPerFrame"] * 100)
    print("| %s | %d/%d | %.1f→%.1f | %.1f→%.1f | %.1f→%.1f | %d→%d | %.3f→%.3f (%s) | %.3f→%.3f (%s) | %.2f%%→%.2f%% | %.1f→%.1f | %.2f→%.2f |" % (
        s, b["frames"], o["frames"], b["int"]["p50"], o["int"]["p50"], b["int"]["p95"], o["int"]["p95"], b["int"]["p99"], o["int"]["p99"], b["int"]["over34"], o["int"]["over34"],
        b["cpu"]["taskMsPerFrame"], o["cpu"]["taskMsPerFrame"], pc(b["cpu"]["taskMsPerFrame"], o["cpu"]["taskMsPerFrame"]),
        b["cpu"]["scriptMsPerFrame"], o["cpu"]["scriptMsPerFrame"], pc(b["cpu"]["scriptMsPerFrame"], o["cpu"]["scriptMsPerFrame"]),
        b["cpu"]["taskPct"], o["cpu"]["taskPct"], b["cost"]["p50"], o["cost"]["p50"],
        (b["uploads"]["pileBytes"] + b["uploads"]["duneBytes"] + b["flakeBatch"]["bytes"]) / b["seconds"] / 1e6, (o["uploads"]["pileBytes"] + o["uploads"]["duneBytes"] + o["flakeBatch"]["bytes"]) / o["seconds"] / 1e6))
print("\n主线程任务 ms/帧 的变化：中位数 %+.1f%%，范围 %+.1f%% … %+.1f%%（%d 个场景）" % (statistics.median(deltas), min(deltas), max(deltas), len(deltas)))
