#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""去注释转换的独立验证器：证明「转换只删了注释、语义与字面量分毫未动」。

转换工具（scripts/js_strip_comments.py，纯 Python 词法扫描）与验证工具（本文件 +
scripts/verify_js_transform.cjs + scripts/vendor/acorn/acorn.js）相互独立：验证器不用
词法器的任何实现细节，注释域由 acorn 从零解析得到，保留策略在裁判里独立重述——两边
策略漂移即 FAIL。五重核对：双侧可解析、AST 等价（仅去 start/end 位置元数据）、
Token 流等价、按注释域逐字节重构、Token 行号向量。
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
  python3 -B scripts/verify_js_transform.py --node <可执行文件>   # 指定裁判用的 Node（Windows 开发机指向宿主自带的 ZCode.exe；
                                                           #   PATH 上没有 node 时也可用环境变量 ZUSAGE_TEST_NODE 指过去）
  python3 -B scripts/verify_js_transform.py --json 报告.json

退出码：0 全部通过；1 验证失败或环境缺失；2 用法错误。
"""
import argparse
import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STRIPPER_PATH = Path(__file__).resolve().with_name("js_strip_comments.py")
JUDGE_PATH = Path(__file__).resolve().with_name("verify_js_transform.cjs")
ACORN_PATH = Path(__file__).resolve().with_name("vendor") / "acorn" / "acorn.js"
JUDGE_TIMEOUT = 180

# 独立裁判用的 Node，解析顺序：调用方显式指定（set_node / --node）→ PATH 上的 node → 环境变量 ZUSAGE_TEST_NODE。
# Windows 开发机 PATH 上通常没有 node，只有宿主自带的 Electron（带 ELECTRON_RUN_AS_NODE=1 当 Node 用）：
# check_all.py / deploy_hot.py 把 --node 转交进来；进程内调用方（发版链、测试）没有 --node 可传，靠这个环境
# 变量指过去——与 tests/helpers/py_test_support.real_node 同一个约定。三处都没有时按验证环境缺失 fail-closed。
NODE_ENV_VAR = "ZUSAGE_TEST_NODE"
_NODE_DEFAULT = "node"
_node_override = None


def set_node(executable):
    """指定独立裁判用的 Node 可执行文件（check_all.py / deploy_hot.py 把 --node 转交到这里）。
    传 None 或默认名 node 恢复默认解析：PATH 上的 node，其次 ZUSAGE_TEST_NODE。"""
    global _node_override
    _node_override = executable or None


def node_executable():
    """裁判用的 Node 可执行文件；找不到返回 None，由调用方按验证环境缺失 fail-closed。
    显式指定的不回落：指定路径不存在就是环境缺失，不静默换用别的 node——「用哪个 node 做验证」不能取决于
    机器环境。不带分隔符的名字按 PATH 解析（与 shutil.which 一致）；默认名 node 等同不指定
    （check_all.py / deploy_hot.py 的 --node 缺省值就是它）。"""
    executable = _node_override
    if executable and executable != _NODE_DEFAULT:
        if os.sep in executable or (os.altsep and os.altsep in executable):
            return executable if Path(executable).is_file() else None
        return shutil.which(executable)
    found = shutil.which(_NODE_DEFAULT)
    if found:
        return found
    candidate = os.environ.get(NODE_ENV_VAR)
    return candidate if candidate and Path(candidate).is_file() else None


def _judge_env():
    """裁判子进程环境：--node 指向宿主的 Electron 时必须带 ELECTRON_RUN_AS_NODE=1，缺了它 Electron 以
    客户端身份启动（撞单实例锁后静默退出），裁判输出落空；对正式 Node 无影响。
    与 check_all.child_env / deploy_hot.node_env 同口径——进程内调用方（deploy_hot）不带这个变量。"""
    return dict(os.environ, ELECTRON_RUN_AS_NODE="1")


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
    # 2.3-rt2 P1：compile 已读字节执行（与全仓加载器同纪律）
    module = importlib.util.module_from_spec(importlib.util.spec_from_file_location(
        "verify_js_transform_stripper", STRIPPER_PATH))
    exec(compile(STRIPPER_PATH.read_bytes(), str(STRIPPER_PATH), "exec"), module.__dict__)
    return module.strip_js_comments


def _load_builder(root, builder_rel):
    path = Path(root) / builder_rel
    if not path.is_file():
        raise VerificationError(f"缺少构建脚本: {path}")
    # 2.3-rt2 P1：compile 已读字节执行，绕开 __pycache__ 预置读通道
    module = importlib.util.module_from_spec(importlib.util.spec_from_file_location(
        "verify_builder_" + path.stem, path))
    exec(compile(path.read_bytes(), str(path), "exec"), module.__dict__)
    return module


def collect_jobs(root, only=None):
    """取「确定源码快照 → 实际交付产物字节」的验证对（2026-12-15 三轮 F03）：
    原文来自构建器自己的拼接入口（未去注释）；候选**直读仓库里将进 ZIP/部署的产物文件**，
    不在验证器内部重新生成替代候选——验证的就是将被消费的那份字节。"""
    root = Path(root)
    jobs = []
    for label, builder_rel, mode, src_rel in PRODUCT_SPECS:
        if only and label not in only:
            continue
        builder = _load_builder(root, builder_rel)
        if mode == "root":
            original = builder.assemble_bytes(root, strip_comments=False)[0]
        else:
            original = builder.assemble_bytes(root / src_rel, strip_comments=False)[0]
        artifact_path = root / label
        if not artifact_path.is_file():
            raise VerificationError(f"产物文件缺失，无法验证实际交付字节: {artifact_path}")
        artifact = artifact_path.read_bytes()
        jobs.append({"label": label,
                     "original": original.decode("utf-8"),
                     "stripped": artifact.decode("utf-8"),
                     "sourceSha256": hashlib.sha256(original).hexdigest(),
                     "artifactSha256": hashlib.sha256(artifact).hexdigest(),
                     "rawBytes": len(original), "strippedBytes": len(artifact)})
    if only:
        missing = only - {job["label"] for job in jobs}
        if missing:
            raise VerificationError("未知产物: " + ", ".join(sorted(missing)))
    return jobs


REQUIRED_CHECKS = ("parseOriginal", "parseStripped", "astEqual", "tokensEqual",
                   "lineNumbersEqual", "reconstruct")


def validate_results(jobs, results):
    """严格校验裁判报告结构（2026-12-15 三轮 §9.3）：数量一致、label 唯一且对位、
    checks 键完整且逐项严格 true、ok 与 checks 一致、失败必带非空 error。
    不接受缺失字段、错序、重复或「ok=true 冒充成功」。"""
    if not isinstance(results, list) or len(results) != len(jobs):
        raise VerificationError(f"裁判结果数量不符: 期望 {len(jobs)} 实得 {len(results) if isinstance(results, list) else '非列表'}")
    seen = set()
    for job, result in zip(jobs, results):
        if not isinstance(result, dict):
            raise VerificationError(f"[{job['label']}] 裁判结果不是对象")
        label = result.get("label")
        if label != job["label"] or label in seen:
            raise VerificationError(f"裁判结果 label 错序/重复: {label!r}（期望 {job['label']!r}）")
        seen.add(label)
        checks = result.get("checks")
        if not isinstance(checks, dict) or set(checks) != set(REQUIRED_CHECKS):
            raise VerificationError(
                f"[{label}] checks 键不完整或多出: {sorted(checks) if isinstance(checks, dict) else type(checks).__name__}")
        for key in REQUIRED_CHECKS:
            if checks[key] is not True and checks[key] is not False:
                raise VerificationError(f"[{label}] check {key} 不是布尔值: {checks[key]!r}")
        expected_ok = all(checks[key] is True for key in REQUIRED_CHECKS)
        if result.get("ok") is not expected_ok:
            raise VerificationError(f"[{label}] ok={result.get('ok')!r} 与 checks 不一致")
        if result.get("ok") is True:
            if result.get("error") is not None:
                raise VerificationError(f"[{label}] ok=true 却携带 error: {result['error']!r}")
        elif not isinstance(result.get("error"), str) or not result["error"]:
            raise VerificationError(f"[{label}] ok=false 缺少非空 error")
    return results


def bundle_source_files(root=ROOT):
    """六个构建器实际消费的分片文件清单（仓库相对 POSIX 路径，排序）。
    发布输入完整性按这份枚举逐文件核对——只把目录名丢进 git status 过滤器不算字节级证明
    （2026-12-15 三轮 F02/§8.2）。"""
    root = Path(root)
    files = []
    for label, builder_rel, mode, src_rel in PRODUCT_SPECS:
        builder = _load_builder(root, builder_rel)
        base = root if mode == "root" else root / src_rel
        if hasattr(builder, "LAYER_ORDER"):
            layer_base = root / src_rel   # market：层目录在 src_rel 之下（base=root 不带 src_rel）
            for layer in builder.LAYER_ORDER:
                files.extend(builder.list_layer_parts(layer_base / layer))
        else:
            files.extend(builder.list_parts(base))
    return sorted(path.relative_to(root).as_posix() for path in files)


def _transient_error(message):
    """2.3-F01e：瞬时失败的 VerificationError 带 transient 标记——deploy_hot 的验证账
    据此不入缓存（裁判 crash/超时可重试），确定性语义失败（候选损坏等）照旧入账去重。"""
    error = VerificationError(message)
    error.transient = True
    return error


def verify_jobs(jobs):
    """送独立裁判核对，返回结果列表；环境缺失或进程异常抛 VerificationError。"""
    if not jobs:
        return []
    if node_executable() is None:
        # 2.3-rt1 F-RT2：环境类瞬时不入账——否则 node 短暂不可用一次就同键永久 BLOCKED（探针实锤）
        raise _transient_error("node 不可用：无法运行独立裁判（fail-closed，不视为验证通过）")
    for path in (JUDGE_PATH, ACORN_PATH):
        if not path.is_file():
            raise _transient_error(f"缺少验证器组件: {path}（瞬时不入账，器材恢复后可直接重试）")
    # ensure_ascii=False：中文原文不膨胀成 \uXXXX（overlay 载荷约减半）；JSON 字符串本身
    # 合法承载这些字符，Node 端按 UTF-8 解码（F09）
    payload = json.dumps({"jobs": jobs}, ensure_ascii=False).encode("utf-8")
    try:
        done = subprocess.run([node_executable(), str(JUDGE_PATH)], input=payload,
                              capture_output=True, timeout=JUDGE_TIMEOUT, env=_judge_env())
    except subprocess.TimeoutExpired as exc:
        raise _transient_error(f"独立裁判超时（{JUDGE_TIMEOUT}s）") from None
    if done.returncode != 0:
        raise _transient_error("独立裁判异常退出: " + done.stderr.decode("utf-8", errors="replace")[:400])
    try:
        report = json.loads(done.stdout.decode("utf-8"))
    except (ValueError, UnicodeDecodeError) as exc:
        raise VerificationError(f"独立裁判输出不是 JSON: {exc}") from None
    if report.get("fatal"):
        raise VerificationError("独立裁判: " + str(report["fatal"]))
    results = validate_results(jobs, report.get("results"))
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


def verify_artifact(label, original_bytes, artifact_bytes):
    """验证「给定的最终候选字节」（§9.1 verify_artifact）：原文与候选都由调用方提供并绑定，
    验证器不在内部重新生成候选。返回 (sourceSha256, artifactSha256)；失败抛 VerificationError。"""
    source_sha = hashlib.sha256(original_bytes).hexdigest()
    artifact_sha = hashlib.sha256(artifact_bytes).hexdigest()
    jobs = [{"label": label, "original": original_bytes.decode("utf-8"),
             "stripped": artifact_bytes.decode("utf-8"),
             "sourceSha256": source_sha, "artifactSha256": artifact_sha}]
    results = validate_results(jobs, verify_jobs(jobs))
    if not results[0]["ok"]:
        raise VerificationError(f"[{label}] {results[0].get('error', 'unknown')}")
    return source_sha, artifact_sha


def _require_judge_result_pair(label, result, kind):
    """2.3-F05：userscript/parse 旁路结果与主路径同一套 ok/error 一致性校验——
    ok=true 不得携带 error，ok=false 必须带非空 error；说谎/被替换的裁判在此 fail-closed。"""
    if not isinstance(result, dict) or result.get("label") != label:
        raise VerificationError(f"{kind}结果 label 错序: 期望 {label}")
    if result.get("ok") is True:
        if result.get("error") is not None:
            raise VerificationError(f"[{label}] {kind} ok=true 却携带 error: {result['error']!r}")
    elif not isinstance(result.get("error"), str) or not result["error"]:
        raise VerificationError(f"[{label}] {kind} ok=false 缺少非空 error")


def verify_userscript_overlays(root=ROOT, entries=(), timeout=None):
    """油猴内嵌验证（F04/§12.1；2.2 R05 收紧为模板形态契约）：
    entries = [(label, userscript_bytes, expected_overlay_bytes)]。acorn 定位真实
    OVERLAY_CODE 声明：恰好 1 处 var 字面量声明且可达、无任何形态的同名遮蔽绑定或
    绑定改写（解构/参数/catch/表达式名/for-in/of）、至少一处可达且不先于声明的消费
    引用、解码值与冻结 ZIP 的 overlay.js 逐字符一致。任一不满足抛 VerificationError。"""
    if not entries:
        return []
    if node_executable() is None:
        # 2.3-rt1 F-RT2：环境类瞬时不入账——否则 node 短暂不可用一次就同键永久 BLOCKED（探针实锤）
        raise _transient_error("node 不可用：无法运行独立裁判（fail-closed，不视为验证通过）")
    for path in (JUDGE_PATH, ACORN_PATH):
        if not path.is_file():
            raise _transient_error(f"缺少验证器组件: {path}（瞬时不入账，器材恢复后可直接重试）")
    payload = json.dumps({"userscriptJobs": [
        {"label": label, "code": code.decode("utf-8"), "expectedOverlay": overlay.decode("utf-8")}
        for label, code, overlay in entries]}, ensure_ascii=False).encode("utf-8")
    try:
        done = subprocess.run([node_executable(), str(JUDGE_PATH)], input=payload,
                              capture_output=True, timeout=timeout or JUDGE_TIMEOUT, env=_judge_env())
    except subprocess.TimeoutExpired:
        raise _transient_error("独立裁判超时") from None
    if done.returncode != 0:
        raise VerificationError("独立裁判异常退出: " + done.stderr.decode("utf-8", errors="replace")[:400])
    try:
        report = json.loads(done.stdout.decode("utf-8"))
    except (ValueError, UnicodeDecodeError) as exc:
        raise VerificationError(f"独立裁判输出不是 JSON: {exc}") from None
    if report.get("fatal"):
        raise VerificationError("独立裁判: " + str(report["fatal"]))
    results = report.get("userscriptResults")
    if not isinstance(results, list) or len(results) != len(entries):
        raise VerificationError("油猴验证结果数量与任务不符")
    for (label, _code, _overlay), result in zip(entries, results):
        _require_judge_result_pair(label, result, "油猴内嵌验证")
        if result.get("ok") is not True:
            raise VerificationError(f"[{label}] 油猴内嵌验证失败: {result.get('error', 'unknown')}")
    return results


def verify_parses(entries=(), timeout=None):
    """合并候选的语法门（§7）：entries = [(label, bytes)]，仅要求 acorn 可解析。"""
    if not entries:
        return []
    if node_executable() is None:
        raise VerificationError("node 不可用：无法运行独立裁判（fail-closed，不视为验证通过）")
    payload = json.dumps({"parseJobs": [
        {"label": label, "code": data.decode("utf-8")} for label, data in entries]},
        ensure_ascii=False).encode("utf-8")
    try:
        done = subprocess.run([node_executable(), str(JUDGE_PATH)], input=payload,
                              capture_output=True, timeout=timeout or JUDGE_TIMEOUT, env=_judge_env())
    except subprocess.TimeoutExpired:
        raise _transient_error("独立裁判超时") from None
    if done.returncode != 0:
        raise VerificationError("独立裁判异常退出: " + done.stderr.decode("utf-8", errors="replace")[:400])
    try:
        report = json.loads(done.stdout.decode("utf-8"))
    except (ValueError, UnicodeDecodeError) as exc:
        raise VerificationError(f"独立裁判输出不是 JSON: {exc}") from None
    if report.get("fatal"):
        raise VerificationError("独立裁判: " + str(report["fatal"]))
    results = report.get("parseResults")
    if not isinstance(results, list) or len(results) != len(entries):
        raise VerificationError("语法门结果数量与任务不符")
    for (label, _data), result in zip(entries, results):
        _require_judge_result_pair(label, result, "合并产物语法门")
        if result.get("ok") is not True:
            raise VerificationError(f"[{label}] 合并产物语法门未通过: {result.get('error', 'unknown')}")
    return results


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
    parser.add_argument("--node", default=None,
                        help="独立裁判用的 Node 可执行文件，默认取 PATH 上的 node（Windows 开发机指向宿主自带的 ZCode.exe）")
    args = parser.parse_args(argv)
    set_node(args.node)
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
        print(f"[通过] {job['label']}  raw={job['rawBytes']} artifact={job['strippedBytes']}  "
              f"src={job['sourceSha256'][:12]} artifact={job['artifactSha256'][:12]}  ({passed})")
    if args.json:
        report = {"ok": True, "root": str(args.root), "results": [
            {"label": job["label"], "sourceSha256": job["sourceSha256"],
             "artifactSha256": job["artifactSha256"], **result}
            for job, result in zip(jobs, results)]}
        args.json.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
