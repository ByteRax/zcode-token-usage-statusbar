#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""aqe_mutation_verify.py — AQE 2.0 定向变异验证器（spec 05「定向变异」/ QA-04）。

对关键不变量做定向变异（删断言目标、破坏授权/关闭逻辑、残留监听器、重复 dispatch…），
验证「预期守卫击杀」；启动即崩（SyntaxError/ImportError…）不算有效击杀；存活/未跑/基线失败如实记录。

安全模型（默认永不碰原文件）：
- 默认 copy 模式：把 --target-root 整树拷进隔离临时目录（shutil.copytree，跳过 .git），
  全部变异与守卫运行都发生在沙箱里，原文件一个字节都不写——因此不需要 --allow-in-place。
- --isolated-dir <dir>：把沙箱临时目录放进指定父目录（必须不在 target-root 内，拒绝自我嵌套）。
- --mode in-place：仅当 target-root 已核实不是所属仓库的主检出（main worktree）时才允许
  （链接 worktree / 临时沙箱目录可以；主仓库检出无条件拒绝，/ 与用户主目录也拒绝）。
  in-place 模式下每个变异都在 finally 里恢复原始字节并核对 SHA-256，不一致即硬失败。
- copy 模式同样逐个变异后恢复沙箱内字节并核对 SHA-256（防变异间互相污染），报告含
  originals_untouched 与原始文件 SHA-256 存证。

每个变异的执行协议（严格按 QA-04）：
  1) 先跑未修改基线 guard_cmd —— 必须 exit 0；否则 BASELINE_FAILED（不 counts 为击杀）。
  2) 断言 old 锚点在目标文件中（锚点必须命中！）；未命中记 NOT_RUN。
     命中后把第一处 old 替换为 new，原子写回（同目录 tmp + os.replace）。
  3) 带 bounded timeout（默认 60s，可用每变异 "timeout" 覆盖）跑 guard_cmd；
     start_new_session=True，超时按进程组 SIGTERM→SIGKILL 清理，不孤儿、不误伤。
  4) 分类：
       exit == 0                                  -> SURVIVED
       超时                                        -> TIMEOUT_HANG
       输出命中 crash_patterns（启动/语法崩溃）      -> CRASH_INVALID（按 QA-04 不算有效击杀！）
       exit != 0 且命中 expected_fail_pattern       -> KILLED
       exit != 0 且未命中 expected_fail_pattern     -> UNEXPECTED_FAIL（不是有效的预期守卫击杀）
     （未指定 expected_fail_pattern 时，非零退出即 KILLED；crash 判定永远优先。）
  5) finally 里恢复原始字节并断言 SHA-256 与原文件一致。

变异 spec（raxbox.aqe.mutations/1）：
  {"schema": "raxbox.aqe.mutations/1", "mutations": [{"id", "description", "file", "old", "new",
    "guard_cmd": [argv...], "expected_fail_pattern": "子串或正则", "crash_patterns": [...], "timeout": 秒}]}

用法：
  python3 -B scripts/aqe_mutation_verify.py --target-root <dir> --spec <mutations.json> \
      [--out <report.json>] [--timeout 60] [--mode copy|in-place] [--isolated-dir <dir>]
退出码：0 全部击杀（all_killed）；1 有存活/崩溃无效/超时/未跑/基线失败；2 用法/spec/安全护栏错误。
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path, PurePosixPath, PureWindowsPath

SPEC_SCHEMA = "raxbox.aqe.mutations/1"
REPORT_SCHEMA = "raxbox.aqe.mutation-report/1"
DEFAULT_CRASH_PATTERNS = ["SyntaxError", "IndentationError", "ImportError", "ReferenceError"]
GUARD_OUTPUT_TAIL = 800
_NO_WINDOW = 0x08000000 if os.name == "nt" else 0


class SpecError(Exception):
    """用法/spec/安全护栏错误 → 退出码 2。"""


def _is_within(child, parent, strict=False):
    """child 是否位于 parent 内（strict=True 排除相等；跨平台大小写归一、跨盘符安全）。"""
    c = os.path.normcase(os.path.realpath(str(child)))
    p = os.path.normcase(os.path.realpath(str(parent)))
    if strict and c == p:
        return False
    try:
        return os.path.commonpath([c, p]) == p
    except ValueError:
        return False


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def atomic_write(path, data):
    tmp = path.with_name(path.name + f".mut{os.getpid()}.tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)


def load_spec(path):
    try:
        spec = json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise SpecError(f"spec 不存在：{path}") from None
    except ValueError as exc:
        raise SpecError(f"spec JSON 损坏：{exc}") from None
    validate_spec(spec)
    return spec


def validate_spec(spec):
    if not isinstance(spec, dict) or spec.get("schema") != SPEC_SCHEMA:
        raise SpecError(f"schema 不认：需要 {SPEC_SCHEMA}")
    muts = spec.get("mutations")
    if not isinstance(muts, list) or not muts:
        raise SpecError("mutations 必须是非空数组")
    seen = set()
    for m in muts:
        for key in ("id", "description", "file", "old", "new", "guard_cmd"):
            if not m.get(key):
                raise SpecError(f"变异缺少必填字段 {key}: {m.get('id') or '?'}")
        if m["id"] in seen:
            raise SpecError(f"变异 ID 重复：{m['id']}")
        seen.add(m["id"])
        if m["old"] == m["new"]:
            raise SpecError(f"{m['id']}: old/new 相同，不是变异")
        raw_file = m["file"]
        if not isinstance(raw_file, str) or "\x00" in raw_file:
            raise SpecError(f"{m['id']}: file 必须是不含 NUL 的字符串路径")
        fp = Path(raw_file)
        win_p = PureWindowsPath(raw_file)
        posix_p = PurePosixPath(raw_file)
        if (fp.is_absolute() or bool(fp.anchor) or bool(win_p.drive) or bool(win_p.root)
                or posix_p.is_absolute() or raw_file.startswith(("/", "\\"))
                or ".." in fp.parts or ".." in win_p.parts or ".." in posix_p.parts):
            raise SpecError(f"{m['id']}: file 必须是 target-root 内的相对路径（拒绝 {raw_file}）")
        if not isinstance(m["guard_cmd"], list) or not all(isinstance(x, str) for x in m["guard_cmd"]):
            raise SpecError(f"{m['id']}: guard_cmd 必须是字符串数组")
        if "timeout" in m and (not isinstance(m["timeout"], (int, float)) or m["timeout"] <= 0):
            raise SpecError(f"{m['id']}: timeout 必须是正数秒")


def pattern_in(text, pattern):
    """expected_fail_pattern / crash_patterns：子串或正则（正则优先，非法正则回落子串）。"""
    if not pattern:
        return False
    try:
        return re.search(pattern, text) is not None
    except re.error:
        return pattern in text


def run_guard(cmd, cwd, timeout):
    """带 bounded timeout 的守卫执行；POSIX 用 start_new_session + 进程组清理不留孤儿；
    Windows 无进程组，退化为进程级 terminate/kill（R1 审查 MINOR-4：不再裸栈 AttributeError）。"""
    start = time.monotonic()
    use_pg = hasattr(os, "killpg")
    popen_kwargs = {"start_new_session": True} if use_pg else {"creationflags": _NO_WINDOW}
    proc = subprocess.Popen(cmd, cwd=str(cwd), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            text=True, encoding="utf-8", errors="replace", **popen_kwargs)
    timed_out = False
    try:
        out, err = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        if use_pg:
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except (ProcessLookupError, PermissionError):
                proc.kill()
        else:
            proc.terminate()
        try:
            out, err = proc.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            if use_pg:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except (ProcessLookupError, PermissionError):
                    pass
            else:
                proc.kill()
            out, err = proc.communicate()
    duration_ms = int((time.monotonic() - start) * 1000)
    return (None if timed_out else proc.returncode), out or "", err or "", timed_out, duration_ms


def is_main_worktree(root):
    """target-root 是否为其所属仓库的主检出（main worktree）。链接 worktree / 非 git 目录都不是。
    判断不了（老 git、git 不可用但仓库存在）一律按主检出处理：护栏 fail closed。"""
    root = root.resolve()

    def git(*a):
        try:
            return subprocess.run(["git", "-C", str(root), *a], capture_output=True, text=True,
                                  encoding="utf-8", errors="replace", timeout=15, creationflags=_NO_WINDOW)
        except Exception:
            return None

    probe = git("rev-parse", "--git-dir")
    if probe is None or probe.returncode != 0:
        return False   # 根本不是 git 仓库（如纯临时目录），按「非主检出」放行（配合 --mode in-place 的显式选择）
    top_out = git("rev-parse", "--show-toplevel")
    if top_out is None or top_out.returncode != 0 or not top_out.stdout.strip():
        return True
    out = git("rev-parse", "--path-format=absolute", "--git-common-dir")
    if out is None or out.returncode != 0:
        out = git("rev-parse", "--git-common-dir")   # 老 git：可能返回相对路径
        if out is None or out.returncode != 0 or not out.stdout.strip():
            return True
    common = Path(out.stdout.strip())
    if not common.is_absolute():
        common = root / common
    try:
        toplevel = Path(top_out.stdout.strip()).resolve()
        common_parent = common.resolve().parent
        # 主检出的顶层等于 common_dir.parent；无论 target-root 是顶层还是其任意子目录一律拒绝（对抗审查 Q04 M2）
        if (os.path.normcase(str(toplevel)) == os.path.normcase(str(common_parent))
                and _is_within(root, toplevel)):
            return True
        return False
    except OSError:
        return True


def resolve_run_root(target_root, mode, isolated_dir):
    """安全护栏：返回实际执行变异的目录（沙箱副本或已核实的隔离 target 本体）。"""
    root = Path(target_root).resolve()
    if not root.is_dir():
        raise SpecError(f"--target-root 不是目录：{root}")
    if mode == "in-place":
        if root == root.parent or os.path.normcase(str(root)) == os.path.normcase(str(Path.home().resolve())):
            raise SpecError(f"拒绝 in-place：target-root 是受保护路径（{root}）")
        if is_main_worktree(root):
            raise SpecError(
                f"拒绝 in-place：{root} 是所属仓库的主检出（main worktree）。"
                "请用默认 copy 模式（沙箱隔离，不需要 --allow-in-place），或对链接 worktree/临时目录运行。")
        return root, None
    # copy 模式：整树拷进隔离临时目录，原文件永不落笔
    parent = None
    if isolated_dir:
        parent = Path(isolated_dir).resolve()
        if _is_within(parent, root):
            raise SpecError(f"拒绝：--isolated-dir 不能在 target-root 内（自我嵌套）：{parent}")
        parent.mkdir(parents=True, exist_ok=True)
    tmp = tempfile.TemporaryDirectory(prefix="aqe-mut-", dir=str(parent) if parent else None)
    sandbox = Path(tmp.name) / "tree"
    shutil.copytree(str(root), str(sandbox), ignore=shutil.ignore_patterns(".git"))
    return sandbox, tmp


def tail(text, limit=GUARD_OUTPUT_TAIL):
    text = text or ""
    return text[-limit:]


def classify_mutation(m, run_root, default_timeout):
    """执行单个变异并返回结果 dict（不含 restore 之外的汇总字段）。"""
    guard = m["guard_cmd"]
    timeout = m.get("timeout") or default_timeout
    result = {"id": m["id"], "description": m["description"], "file": m["file"], "guard": guard}

    # 1) 未修改基线必须先通过（缓存在调用方，这里假定已通过）
    f = run_root / m["file"]
    resolved = f.resolve()
    if not _is_within(resolved, run_root, strict=True):
        result.update(status="NOT_RUN", detail=f"file 越出 target-root：{m['file']}")
        return result
    if not f.is_file():
        result.update(status="NOT_RUN", detail=f"目标文件不存在：{m['file']}")
        return result

    original = f.read_bytes()
    original_sha = sha256_bytes(original)
    result["original_sha256"] = original_sha
    anchor = m["old"].encode("utf-8")

    status = detail = None
    code = out = err = None
    timed_out = False
    duration_ms = 0
    try:
        # 2) 锚点必须命中；命中后原子写回变异体
        if anchor not in original:
            result.update(status="NOT_RUN", detail="锚点未命中（old 不在目标文件中）：spec 与代码不同步，须先对齐")
            return result
        atomic_write(f, original.replace(anchor, m["new"].encode("utf-8"), 1))

        # 3) bounded 守卫运行
        code, out, err, timed_out, duration_ms = run_guard(guard, run_root, timeout)
        combined = (out or "") + "\n" + (err or "")
        crash_hits = [p for p in (m.get("crash_patterns") or DEFAULT_CRASH_PATTERNS) if pattern_in(combined, p)]

        # 4) 分类（crash 判定永远优先：启动即崩不算有效击杀，QA-04）
        if timed_out:
            status, detail = "TIMEOUT_HANG", f"guard 超时（>{timeout}s），进程组已 SIGTERM/SIGKILL 清理"
        elif crash_hits:
            status, detail = "CRASH_INVALID", "启动/语法崩溃，不算有效击杀（QA-04）：" + ",".join(crash_hits)
        elif code == 0:
            status, detail = "SURVIVED", "变异后守卫仍通过：守卫没盯住该不变量"
        else:
            expected = m.get("expected_fail_pattern")
            if not expected or pattern_in(combined, expected):
                status, detail = "KILLED", "守卫按预期失败：有效击杀"
            else:
                status, detail = "UNEXPECTED_FAIL", f"守卫失败但未出现预期模式 {expected!r}（不算有效的预期守卫击杀）"
    finally:
        # 5) 无条件恢复原始字节并核对 SHA-256
        f.write_bytes(original)
        restored_sha = sha256_bytes(f.read_bytes())
        result["restored_sha256"] = restored_sha
        result["restore_verified"] = restored_sha == original_sha
        if restored_sha != original_sha:
            raise SpecError(f"{m['id']}: 恢复后 SHA-256 与原文件不一致！文件：{f}")

    result.update(status=status, detail=detail, exit=code, timed_out=timed_out,
                  duration_ms=duration_ms, stdout_tail=tail(out), stderr_tail=tail(err))
    return result


def verify_mutations(run_root, spec, timeout=60):
    """在已就绪的执行根（沙箱副本或已核实隔离的 target 本体）上跑全部变异。"""
    total = len(spec["mutations"])
    results = []
    baseline_cache = {}
    # 逐变异先跑基线（同一 guard_cmd 只跑一次；每个变异结束都恢复原字节，基线始终等价未修改态）
    for m in spec["mutations"]:
        key = tuple(m["guard_cmd"])
        if key not in baseline_cache:
            code, out, err, timed_out, _ = run_guard(m["guard_cmd"], run_root, timeout)
            baseline_cache[key] = {"ok": code == 0 and not timed_out, "exit": code,
                                   "timed_out": timed_out, "stdout_tail": tail(out), "stderr_tail": tail(err)}
        base = baseline_cache[key]
        result = {"id": m["id"], "description": m["description"], "file": m["file"], "guard": m["guard_cmd"],
                  "baseline_ok": base["ok"], "baseline_exit": base["exit"], "baseline_timed_out": base["timed_out"],
                  "baseline_stdout_tail": base["stdout_tail"], "baseline_stderr_tail": base["stderr_tail"]}
        if not base["ok"]:
            result.update(status="BASELINE_FAILED",
                          detail=f"未修改基线 guard 失败（exit={base['exit']}）：环境先修好，基线失败不算击杀")
            results.append(result)
            continue
        results.append({**result, **classify_mutation(m, run_root, timeout)})

    counts = {"total": total, "killed": 0, "survived": 0, "crash_invalid": 0,
              "timeout": 0, "not_run": 0, "baseline_failed": 0, "unexpected_fail": 0}
    for r in results:
        counts[{"KILLED": "killed", "SURVIVED": "survived", "CRASH_INVALID": "crash_invalid",
                 "TIMEOUT_HANG": "timeout", "NOT_RUN": "not_run", "BASELINE_FAILED": "baseline_failed",
                 "UNEXPECTED_FAIL": "unexpected_fail"}[r["status"]]] += 1
    counts["all_killed"] = counts["killed"] == total and total > 0
    return {
        "restore_verified": all(r.get("restore_verified", True) for r in results),
        "counts": counts,
        "mutations": results,
    }


def main(argv=None):
    ap = argparse.ArgumentParser(description="AQE targeted mutation verifier (QA-04; isolated sandbox by default)")
    ap.add_argument("--target-root", required=True, help="被变异的树（默认整树拷进隔离临时目录，原文件零写入）")
    ap.add_argument("--spec", required=True, help="变异 spec JSON（raxbox.aqe.mutations/1）")
    ap.add_argument("--out", default=os.path.join(tempfile.gettempdir(), f"aqe-mutation-report-{int(time.time())}.json"))
    ap.add_argument("--timeout", type=float, default=60, help="单次 guard 超时秒数（默认 60）")
    ap.add_argument("--mode", choices=["copy", "in-place"], default="copy")
    ap.add_argument("--isolated-dir", default=None, help="copy 模式沙箱的父目录（不得在 target-root 内）")
    args = ap.parse_args(argv)

    # 安全护栏在最前：先决定「在哪里跑」（默认隔离沙箱；in-place 仅限已核实的非主检出目标），
    # 再读 spec——护栏拒绝时连 spec 都不读、不动任何文件。
    try:
        run_root, sandbox_tmp = resolve_run_root(args.target_root, args.mode, args.isolated_dir)
    except SpecError as exc:
        print(f"[变异] {exc}", file=sys.stderr)
        return 2
    report = None
    try:
        try:
            spec = load_spec(args.spec)
            report = verify_mutations(run_root, spec, timeout=args.timeout)
        except SpecError as exc:
            print(f"[变异] {exc}", file=sys.stderr)
            return 2
    finally:
        if sandbox_tmp is not None:
            sandbox_tmp.cleanup()
    report.update({
        "schema": REPORT_SCHEMA,
        "target_root": str(Path(args.target_root).resolve()),
        "mode": args.mode,
        "sandbox": None if args.mode == "in-place" else str(run_root),
        "originals_untouched": args.mode != "in-place",   # copy 模式原树零写入；in-place 靠逐变异 SHA-256 核对
    })
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.name + f".tmp{os.getpid()}")
    tmp.write_bytes(json.dumps(report, ensure_ascii=False, indent=1, sort_keys=True).encode("utf-8"))
    os.replace(tmp, out)
    c = report["counts"]
    print(f"MUT total={c['total']} killed={c['killed']} survived={c['survived']} crash_invalid={c['crash_invalid']} "
          f"timeout={c['timeout']} not_run={c['not_run']} baseline_failed={c['baseline_failed']} "
          f"unexpected_fail={c['unexpected_fail']} all_killed={str(c['all_killed']).lower()} -> {out}")
    return 0 if c["all_killed"] else 1


if __name__ == "__main__":
    sys.exit(main())
