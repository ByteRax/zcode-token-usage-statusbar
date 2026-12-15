#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""去注释转换的独立验证器：证明「转换只删了注释、语义与字面量分毫未动」。

转换工具（scripts/js_strip_comments.py，纯 Python 词法扫描）与验证工具（本文件 +
scripts/verify_js_transform.cjs + scripts/vendor/acorn/acorn.js）相互独立：验证器不用
词法器的任何实现细节，注释域由 acorn 从零解析得到，保留策略在裁判里独立重述——两边
策略漂移即 FAIL。四重核对：语法可解析、AST 等价（仅去 start/end 位置元数据）、
Token 流等价、按注释域重构产物逐字节相等。

口径（/goal 构建安全 2.0 §9）：
- 六个拼接产物逐一验证，禁止用 overlay 的结果代替其它产物；
- sync_plugin --check 之后、发版 preflight 内强制运行；node 或 vendored acorn 缺失
  属于验证环境缺失，按失败处理（fail-closed），不得视为验证通过；
- 纯开发侧调用（tests/test_verify_js_transform.py）也走同一入口，保证测的就是发布用的。

用法：
  python3 -B scripts/verify_js_transform.py                 # 验证全部六个产物
  python3 -B scripts/verify_js_transform.py --list          # 只列产物清单
  python3 -B scripts/verify_js_transform.py --only overlay.js
  python3 -B scripts/verify_js_transform.py --json 报告.json

退出码：0 全部通过；1 验证失败或环境缺失；2 用法错误。
"""
import argparse
import importlib.util
import json
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STRIPPER_PATH = Path(__file__).resolve().with_name("js_strip_comments.py")
JUDGE_PATH = Path(__file__).resolve().with_name("verify_js_transform.cjs")
ACORN_PATH = Path(__file__).resolve().with_name("vendor") / "acorn" / "acorn.js"
JUDGE_TIMEOUT = 180

# 与 scripts/deploy_hot.py 的 _BUNDLE_SPECS 同源的产品集（assets-view 页面不去注释，不在列）。
# (产物相对路径, 构建脚本, assemble_bytes 目录参数形态 "src_dir"|"root", 分片源目录)
PRODUCT_SPECS = (
    ("overlay.js", "scripts/build_overlay.py", "src_dir", "src/overlay"),
    ("quota-client.cjs", "scripts/build_quota.py", "src_dir", "src/quota"),
    ("model-puller.cjs", "scripts/build_puller.py", "src_dir", "src/puller"),
    ("sysmon-client.cjs", "scripts/build_sysmon.py", "src_dir", "src/sysmon"),
    ("pet-library.cjs", "scripts/build_pet.py", "src_dir", "src/pet"),
    ("plugins/zcode-token-usage-statusbar/market-engine.cjs", "scripts/build_market.py", "root", "src/market"),
)


class VerificationError(ValueError):
    """验证环境缺失或验证失败。发版链上必须 fail-closed。"""


def load_stripper():
    if not STRIPPER_PATH.is_file():
        raise VerificationError(f"缺少转换器: {STRIPPER_PATH}")
    spec = importlib.util.spec_from_file_location("verify_js_transform_stripper", STRIPPER_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.strip_js_comments


def _load_builder(root, builder_rel):
    path = Path(root) / builder_rel
    if not path.is_file():
        raise VerificationError(f"缺少构建脚本: {path}")
    spec = importlib.util.spec_from_file_location("verify_builder_" + path.stem, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def collect_jobs(root, only=None):
    """按各构建器自己的拼接入口取「原文（未去注释拼接）→ 词法器候选」的验证对。"""
    root = Path(root)
    strip = load_stripper()
    jobs = []
    for label, builder_rel, mode, src_rel in PRODUCT_SPECS:
        if only and label not in only:
            continue
        builder = _load_builder(root, builder_rel)
        if mode == "root":
            original = builder.assemble_bytes(root, strip_comments=False)[0]
        else:
            original = builder.assemble_bytes(root / src_rel, strip_comments=False)[0]
        stripped = strip(original.decode("utf-8")).encode("utf-8")
        jobs.append({"label": label, "original": original.decode("utf-8"),
                     "stripped": stripped.decode("utf-8"),
                     "rawBytes": len(original), "strippedBytes": len(stripped)})
    if only:
        missing = only - {job["label"] for job in jobs}
        if missing:
            raise VerificationError("未知产物: " + ", ".join(sorted(missing)))
    return jobs


def verify_jobs(jobs):
    """送独立裁判核对，返回结果列表；环境缺失或进程异常抛 VerificationError。"""
    if not jobs:
        return []
    if shutil.which("node") is None:
        raise VerificationError("node 不可用：无法运行独立裁判（fail-closed，不视为验证通过）")
    for path in (JUDGE_PATH, ACORN_PATH):
        if not path.is_file():
            raise VerificationError(f"缺少验证器组件: {path}")
    payload = json.dumps({"jobs": jobs}, ensure_ascii=True).encode("utf-8")
    try:
        done = subprocess.run([shutil.which("node"), str(JUDGE_PATH)], input=payload,
                              capture_output=True, timeout=JUDGE_TIMEOUT)
    except subprocess.TimeoutExpired as exc:
        raise VerificationError(f"独立裁判超时（{JUDGE_TIMEOUT}s）") from None
    if done.returncode != 0:
        raise VerificationError("独立裁判异常退出: " + done.stderr.decode("utf-8", errors="replace")[:400])
    try:
        report = json.loads(done.stdout.decode("utf-8"))
    except (ValueError, UnicodeDecodeError) as exc:
        raise VerificationError(f"独立裁判输出不是 JSON: {exc}") from None
    if report.get("fatal"):
        raise VerificationError("独立裁判: " + str(report["fatal"]))
    results = report.get("results")
    if not isinstance(results, list) or len(results) != len(jobs):
        raise VerificationError("独立裁判结果数量与任务不符")
    return results


def assemble_products(root=ROOT):
    """按各构建器的生产口径（默认去注释）现建六个拼接产物，返回 {label: bytes}。
    供发布 preflight 把「仓库里将进 ZIP 的产物字节」与「同一转换的现建产物」逐字节绑定——
    只验证转换本身不等于验证了产物（2026-12-15 二轮审查 F2）。"""
    root = Path(root)
    out = {}
    for label, builder_rel, mode, src_rel in PRODUCT_SPECS:
        builder = _load_builder(root, builder_rel)
        if mode == "root":
            out[label] = builder.assemble_bytes(root)[0]
        else:
            out[label] = builder.assemble_bytes(root / src_rel)[0]
    return out


def verify_products(root=ROOT, only=None):
    """收集全部产品验证对并核对；任何一项失败抛 VerificationError。返回 (jobs, results)。"""
    jobs = collect_jobs(root, only)
    results = verify_jobs(jobs)
    for job, result in zip(jobs, results):
        if not result.get("ok"):
            raise VerificationError(
                f"[{job['label']}] 转换验证失败: {result.get('error', 'unknown')}; checks={result.get('checks')}")
    return jobs, results


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--only", action="append", help="只验证指定产物（可多次）")
    parser.add_argument("--list", action="store_true", help="只列产物清单")
    parser.add_argument("--json", type=Path, help="把报告写到该路径")
    args = parser.parse_args(argv)
    if args.list:
        for label, _, _, _ in PRODUCT_SPECS:
            print(label)
        return 0
    try:
        jobs, results = verify_products(args.root, set(args.only) if args.only else None)
    except VerificationError as exc:
        print(f"verify_js_transform: {exc}", file=sys.stderr)
        return 1
    for job, result in zip(jobs, results):
        checks = result.get("checks", {})
        passed = ",".join(key for key, ok in checks.items() if ok)
        print(f"[通过] {job['label']}  raw={job['rawBytes']} stripped={job['strippedBytes']}  ({passed})")
    if args.json:
        report = {"ok": True, "root": str(args.root), "results": [
            {"label": job["label"], **result} for job, result in zip(jobs, results)]}
        args.json.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
