# -*- coding: utf-8 -*-
"""「会加载主进程内核」测试语料清单的派生与过时自检（S3 按内容派生选测的第一块地基）。

scripts/kernel_loaders_corpus.json 是 impact 规则 fam_kernel_loaders 的测试清单来源：改了内核
（inject-main.cjs / main-supervisor.cjs）时 --dev 按它把会加载内核的测试选进定向子集。清单按内容派生：
- 点名：测试文件文本里出现 "inject-main"（读内核源码或整份加载）；
- 经切片助手：调用 sliceInject / getInjectSlice / readInjectSource；
- 经会读内核的 helper：require 了 tests/helpers/ 下文本里含 "inject-main" 的 helper
  （overlay-extract.cjs 例外：它同时切 overlay.js，只有用到内核切片函数才算）。

本文件既是自检也是再生成入口：
  python3 -B scripts/check_kernel_corpus.py --check   # 清单过时（或规则未同步）时退出码 1
  python3 -B scripts/check_kernel_corpus.py --write   # 重新生成清单（顺手核对规则里的清单一致）
"""
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
MANIFEST = ROOT / "scripts" / "kernel_loaders_corpus.json"
RULES = ROOT / "scripts" / "check_impact_rules.json"
FAMILY_ID = "fam_kernel_loaders"
SLICE_RE = re.compile(r"\b(?:sliceInject|getInjectSlice|readInjectSource)\s*\(")


def kernel_helpers(tests_dir):
    out = []
    for p in sorted((tests_dir / "helpers").iterdir()):
        if p.is_file() and p.suffix in (".cjs", ".py") and "inject-main" in p.read_text(encoding="utf-8", errors="replace"):
            if p.name != "overlay-extract.cjs":   # 同时切 overlay.js：只有用到内核切片函数才算（下方 SLICE_RE）
                out.append(p.name)
    return out


CORPUS_TEST_NAME = "test_kernel_loaders_corpus.py"   # 本清单的自检测试：只读文本做派生比对，自己不加载内核，不进清单


def derive(root=ROOT):
    tests_dir = root / "tests"
    helpers = kernel_helpers(tests_dir)
    # 允许紧跟 "/"：require("./helpers/<helper>.cjs") 这种路径形态就是真实的加载方式，不能排除（宁多选不漏选）
    helper_re = re.compile(r"(?<![\w$])(?:" + "|".join(re.escape(h) for h in helpers) + r")")

    node, py = [], []
    for p in sorted(tests_dir.iterdir()):
        if not p.is_file() or p.name == CORPUS_TEST_NAME:
            continue
        s = p.read_text(encoding="utf-8", errors="replace")
        loads = "inject-main" in s or bool(SLICE_RE.search(s)) or bool(helper_re.search(s))
        if p.name.endswith(".test.cjs") and loads:
            node.append("tests/" + p.name)
        elif p.name.startswith("test_") and p.suffix == ".py" and loads:
            py.append("tests/" + p.name)
    return sorted(node), sorted(py)


def _write_lf(path, text):
    # 仓库属性 eol=lf：Path.write_text 在 Windows 会把 \n 翻成 CRLF，重生成的清单与规则就和检出字节不一致
    # （每日巡检 2026-12-21）。README 的下限是 Python 3.8，没有 Path.write_text(newline=…)，按 ui_lab_build.py 的写法走 open。
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)


def write_manifest():
    node, py = derive()
    _write_lf(MANIFEST, json.dumps({
        "schema_version": 1,
        "note": MANIFEST_NOTE,
        "node": node,
        "python": py,
    }, ensure_ascii=False, indent=1) + "\n")
    rules_path = ROOT / "scripts" / "check_impact_rules.json"
    rules = json.loads(rules_path.read_text(encoding="utf-8"))
    fam = next((r for r in rules.get("rules", []) if r.get("id") == FAMILY_ID), None)
    if fam is not None:
        fam["node_patterns"] = node
        fam["python_patterns"] = py
        _write_lf(rules_path, json.dumps(rules, ensure_ascii=False, indent=2) + "\n")
    return node, py


MANIFEST_NOTE = ("按内容派生的「会加载主进程内核（inject-main.cjs / main-supervisor.cjs / 域文件）」测试清单：点名 require、"
                 "经切片助手（sliceInject/getInjectSlice/readInjectSource）或经会读内核的 helper。"
                 "派生规则与过时自检见 tests/test_kernel_loaders_corpus.py 与 scripts/check_kernel_corpus.py；"
                 "改测试文件后若清单过时该测试会红。")


def check():
    data = json.loads(MANIFEST.read_text(encoding="utf-8"))
    node, py = derive()
    problems = []
    if data.get("note") != MANIFEST_NOTE:
        problems.append("note 与派生器不一致（说明文案改了没重生成）")
    if data.get("node") != node:
        problems.append("node 清单过时：实际 %d 项，清单 %d 项；差异 " % (len(node), len(data.get("node", []))) +
                        str({"缺": sorted(set(node) - set(data.get("node", [])))[:6], "多": sorted(set(data.get("node", [])) - set(node))[:6]}))
    if data.get("python") != py:
        problems.append("python 清单过时：实际 %d 项，清单 %d 项；差异 " % (len(py), len(data.get("python", []))) +
                        str({"缺": sorted(set(py) - set(data.get("python", [])))[:6], "多": sorted(set(data.get("python", [])) - set(py))[:6]}))
    rules = json.loads(RULES.read_text(encoding="utf-8"))
    fam = next((r for r in rules.get("rules", []) if r.get("id") == FAMILY_ID), None)
    if fam is None:
        problems.append("check_impact_rules.json 里没有 %s 家族" % FAMILY_ID)
    else:
        if fam.get("node_patterns") != node:
            problems.append("规则 %s 的 node_patterns 与清单不一致（各 %d/%d 项）" % (FAMILY_ID, len(fam.get("node_patterns", [])), len(node)))
        if fam.get("python_patterns") != py:
            problems.append("规则 %s 的 python_patterns 与清单不一致（各 %d/%d 项）" % (FAMILY_ID, len(fam.get("python_patterns", [])), len(py)))
    for rel in node + py:
        if not (ROOT / rel).is_file():
            problems.append("清单里的文件不存在：" + rel)
    return problems


def main():
    arg = sys.argv[1] if len(sys.argv) > 1 else "--check"
    if arg == "--write":
        node, py = write_manifest()
        print("清单已重生成：node %d 项、python %d 项" % (len(node), len(py)))
        problems = check()
    elif arg == "--check":
        problems = check()
    else:
        raise SystemExit("用法：check_kernel_corpus.py --check | --write")
    if problems:
        print("\n".join("清单问题：" + p for p in problems))
        raise SystemExit(1)
    print("kernel loaders corpus 一致（node %d、python %d）" % tuple(len(json.loads(MANIFEST.read_text(encoding="utf-8"))[k]) for k in ("node", "python")))


if __name__ == "__main__":
    main()
