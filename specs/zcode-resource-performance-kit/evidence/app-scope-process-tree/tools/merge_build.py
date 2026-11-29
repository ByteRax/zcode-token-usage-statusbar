#!/usr/bin/env python3
"""把「本次改动」（fa65f601 → 工作树 overlay.js）叠加到运行目录当前的 overlay.js 上，生成超集产物。
运行目录已被并行会话（enhance-mention v499）领先：直接部署会抹掉对方的功能，所以以运行目录当前文件为基线做三方合并。
唯一会冲突的是 VERSION 台账那一整行（双方都改了）：按「对方的行 + 本次对 v498 行的追加」合成。
合并后做双向等价校验：去掉台账行后，「超集 − 对方增量」必须等于工作树产物，「超集 − 本次增量」必须等于运行目录文件。
用法：python3 -B merge_build.py [--base fa65.js] [--out merged.js]
"""
import difflib, hashlib, os, pathlib, subprocess, sys

ROOT = pathlib.Path(os.environ.get("RC_WT") or pathlib.Path.home() / "Workspace/AI/Python/zcode-token-usage-statusbar/.worktrees/resource-center")   # 工作树：RC_WT 或 HOME 下默认位置
BASE = pathlib.Path(sys.argv[sys.argv.index("--base") + 1]) if "--base" in sys.argv else pathlib.Path("/tmp/rc-guard/overlay.fa65.js")
OUT = pathlib.Path(sys.argv[sys.argv.index("--out") + 1]) if "--out" in sys.argv else pathlib.Path("/tmp/rc-guard/merge/merged.js")
RUNTIME = pathlib.Path(os.path.expanduser("~/.zcode/zcode-token-usage-statusbar/overlay.js"))
MINE = ROOT / "overlay.js"

def sha(p): return hashlib.sha256(p.read_bytes()).hexdigest()[:16]
def lines(p): return p.read_text(encoding="utf-8").split("\n")
def ledger_index(ls):
    idx = [i for i, l in enumerate(ls) if l.lstrip().startswith('var VERSION = "v4')]
    assert len(idx) == 1, idx
    return idx[0]
def changed(a, b):   # 两个行列表之间的增删行（不含行号），用于等价校验
    out = []
    for l in difflib.unified_diff(a, b, n=0, lineterm=""):
        if l.startswith(("+", "-")) and not l.startswith(("+++", "---")):
            out.append(l)
    return out

base, mine, rt = lines(BASE), lines(MINE), lines(RUNTIME)
print("base  ", sha(BASE), len(base), "lines")
print("mine  ", sha(MINE), len(mine), "lines")
print("runtime", sha(RUNTIME), len(rt), "lines")
iB, iM, iR = ledger_index(base), ledger_index(mine), ledger_index(rt)
LB, LM, LR = base[iB], mine[iM], rt[iR]
assert LB.startswith('    var VERSION = "v498";'), LB[:40]
assert LM.startswith('    var VERSION = "v498";'), LM[:40]
assert LR.startswith('    var VERSION = "v499";'), LR[:40]   # 并行会话的版本号；若变了需要人工看一眼
# 台账行：对方的行 = 「v498→v499 的 fa65 行」+ 追加的 v499 行；超集 = 「v498→v499 的工作树行」+ 同一段追加
headOld, headNew = '    var VERSION = "v498";', '    var VERSION = "v499";'
assert LR.startswith(LB.replace(headOld, headNew, 1)), "运行目录台账行不是 fa65 台账行 + 追加：需人工合并"
v499Row = LR[len(LB.replace(headOld, headNew, 1)):]
assert v499Row, "没取到对方的 v499 台账行"
L_merged = LM.replace(headOld, headNew, 1) + v499Row

# 三方合并（git merge-file 把冲突写进文件；预期只有台账行冲突）
tmp_ours, tmp_base, tmp_theirs = (pathlib.Path("/tmp/rc-guard/merge") / n for n in ("ours.js", "base.js", "theirs.js"))
for p, src in ((tmp_ours, MINE), (tmp_base, BASE), (tmp_theirs, RUNTIME)):
    p.write_bytes(src.read_bytes())
r = subprocess.run(["git", "merge-file", "-p", "-L", "mine", "-L", "base", "-L", "runtime", str(tmp_ours), str(tmp_base), str(tmp_theirs)],
                   capture_output=True, text=True)
assert r.returncode in (0, 1), r.stderr[:200]
merged = r.stdout.split("\n")
conflicts = [i for i, l in enumerate(merged) if l.startswith(("<<<<<<< ", "=======\n")) or l == "=======" or l.startswith(">>>>>>> ")]
print("conflict marker lines:", len(conflicts), "at", conflicts[:6])
if conflicts:
    s = conflicts[0]
    # 期望冲突块形如：<<<<<<< mine / 我方台账行 / ======= / 对方台账行 / >>>>>>> runtime
    e = next(i for i in range(s, len(merged)) if merged[i].startswith(">>>>>>> "))
    assert e - s == 4 and merged[s + 1] == LM and merged[s + 3] == LR, "冲突块不是预期的那一行，需人工合并：" + str(merged[s:e + 1])[:300]
    merged[s:e + 1] = [L_merged]
    assert not any(l.startswith(("<<<<<<< ", ">>>>>>> ")) or l == "=======" for l in merged), "还有别的冲突"
    iX = s
else:
    # 没有冲突标记时 git 可能已经自动合了；确保台账行用的是合成结果
    iX = ledger_index(merged)
    merged[iX] = L_merged
merged_text = "\n".join(merged)
OUT.write_text(merged_text, encoding="utf-8")
OUT.chmod(0o644)
print("merged", sha(OUT), len(merged), "lines ->", OUT)
# 双向等价校验（去掉台账行）：超集 − 对方增量 = 工作树产物；超集 − 本次增量 = 运行目录文件
mb, mm, mr, mx = base[:iB] + base[iB + 1:], mine[:iM] + mine[iM + 1:], rt[:iR] + rt[iR + 1:], merged[:iX] + merged[iX + 1:]
theirDelta, myDelta = changed(mb, mr), changed(mb, mm)
assert changed(mm, mx) == theirDelta, "「超集 − 工作树产物」与对方的增量不一致"
assert changed(mr, mx) == myDelta, "「超集 − 运行目录文件」与本次增量不一致"
print("equivalence ok: their delta", len(theirDelta), "lines; my delta", len(myDelta), "lines")
chk = subprocess.run(["node", "--check", str(OUT)], capture_output=True, text=True)
print("node --check:", "OK" if chk.returncode == 0 else chk.stderr[:300])
sys.exit(0 if chk.returncode == 0 else 1)
