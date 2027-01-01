# -*- coding: utf-8 -*-
"""RaxBox 改名 R2 · A03 合成数据差分驱动（prepare/data.md D2）。

输入「旧树根」「新树根」「样本目录」（tests/helpers/rename_data_fixture.build_sample 铺的合成样本），
对两棵树各跑一次同冻结钟、同样本的 CLI 统计（python3 -I 隔离模式，tests/helpers/rename_data_worker.py），
再比较并输出 JSON 报告（--out，只含脱敏计数与差异）：

  - 四卡原始计数及拆分：本轮统计（last_turn）、会话累计（session）、今日合计（today）、
    项目累计（project ＋ all_projects）
  - Token 拆分（input/output/reasoning/cache_read/cache_write/total）与模型统计（today.models、
    all_projects.models）
  - 生效配置与未知字段集（样本配置键是否被该树源码认识）
  - quota-secrets.json 的 sha256 与权限位
  - zusage3.* 持久偏好快照（排除心跳等易变键）＋ 两棵树 src/overlay 的键清单增删
  - 主题资源字节摘要（样本 userData/raxbox-theme 整树 sha256）

退出码：0 两树零差异（快照全树与侧车逐项相等）；1 有差异（差异列在 report.diff）；
2 用法错误。差分全程不出网、不写样本目录、不触碰真实 ~/.zcode。

scripts/dev/ 不存在，按任务书落位在 tests/helpers/。
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import rename_data_fixture as fixture   # noqa: E402

REPO_DEFAULT = Path(__file__).resolve().parents[2]

TOKEN_KEYS = ("input", "output", "reasoning", "cache_read", "cache_write", "total")
# 快照里合法随进程变化的叶子键：出现在这些键上的差异不算数（其余一律算真差异）。
VOLATILE_LEAF_KEYS = {"pid", "runtimeInstanceId", "gen", "bootMs", "uptimeMs", "revNonce"}
# 未知键扫描的源码范围（识别「树是否认识某配置键」用，宁可偏宽）。
SCAN_GLOBS = ("*.py", "*.cjs", "src/overlay/*.js", "src/overlay/**/*.js")


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def dir_digest(root):
    """整树字节摘要：sorted(relpath) 逐文件 sha256 后再总 sha256（重命名＝差异）。"""
    root = Path(root)
    h = hashlib.sha256()
    files = sorted(p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file())
    for rel in files:
        h.update(rel.encode("utf-8"))
        h.update(sha256_file(root / rel).encode("utf-8"))
        h.update(b"\n")
    return {"algo": "sha256(rel+bytes)", "files": len(files), "digest": h.hexdigest()}


def scan_tree_keys(tree):
    """树源码里出现过的 zusage3.<key> 字面量集合（排除心跳等易变键）。"""
    tree = Path(tree)
    found = set()
    import re
    pat = re.compile(r"zusage3\.[A-Za-z0-9_]+")
    for pattern in ("src/overlay/*.js",):
        for f in tree.glob(pattern):
            try:
                text = f.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            found.update(pat.findall(text))
    return {k for k in found if not k.startswith(fixture.HEARTBEAT_KEY_PREFIXES)}


def config_keys_known_by_tree(tree, keys):
    """对样本配置的每个键，判断树源码是否认识它：键名以词边界出现在任意源码里
    （Python 的 "key" 与 JS 的 .key / key: 都算认识；raxboxFuture 这类真未知键两侧都应 False）。"""
    tree = Path(tree)
    corpus = []
    for pattern in SCAN_GLOBS:
        for f in tree.glob(pattern):
            if f.is_file():
                try:
                    corpus.append(f.read_text(encoding="utf-8", errors="replace"))
                except OSError:
                    pass
    blob = "\n".join(corpus)
    import re
    return {k: bool(re.search(r"\b" + re.escape(k) + r"\b", blob)) for k in keys}


def canon_diff(a, b, path="$", out=None):
    """递归收集两棵 JSON 树的叶子差异；VOLATILE_LEAF_KEYS 上的差异忽略。"""
    if out is None:
        out = []
    leaf = path.rsplit(".", 1)[-1] if "." in path else path.strip("$.")
    if isinstance(a, dict) and isinstance(b, dict):
        for key in sorted(set(a) | set(b)):
            if key in VOLATILE_LEAF_KEYS:
                continue
            canon_diff(a.get(key), b.get(key), f"{path}.{key}", out)
    elif a != b:
        out.append({"path": path, "leaf": leaf, "old": _short(a), "new": _short(b)})
    return out


def _short(value, limit=120):
    text = json.dumps(value, ensure_ascii=False, sort_keys=True, default=str)
    return text if len(text) <= limit else text[:limit] + f"…(len={len(text)})"


def _redact_forms(path):
    """一个样本根的全部等价拼法：原样、realpath、以及两者去/加 /private 前缀的变体
    （macOS 上 Path.resolve 会把 /tmp 变 /private/tmp，而配置里的字面量未必跟着变）。"""
    s = str(path)
    forms = {s, os.path.realpath(s)}
    for f in list(forms):
        if f.startswith("/private/"):
            forms.add(f[len("/private"):])
        else:
            forms.add("/private" + f)
    return forms


def redact_result(result, sample_old, sample_new=None):
    """整份报告把样本根路径替换成 <sample>／<sample-new>（含 macOS /private 前缀变体）：
    证据只含脱敏计数与差异——样本路径是本轮临时目录，不含任何真实用户路径。"""
    text = json.dumps(result, ensure_ascii=False, indent=1)
    subs = []
    if sample_new and sample_new != sample_old:
        subs += [(form, "<sample-new>") for form in _redact_forms(sample_new)]
    subs += [(form, "<sample>") for form in _redact_forms(sample_old)]
    subs.sort(key=lambda p: -len(p[0]))   # 先长后短：sample-broken 不被 sample 前缀截断
    for needle, repl in subs:
        text = text.replace(needle, repl)
    return json.loads(text)


def stage_tree(tree, sample, worker_src, stage_root, label):
    """把树的根级 *.py ＋ 样本运行目录内容复制进全新 stage（两树各一份，同字节同权限）。"""
    tree = Path(tree).resolve()
    stage = Path(stage_root) / f"stage-{label}"
    stage.mkdir(parents=True)
    for py in sorted(tree.glob("*.py")):
        shutil.copy2(py, stage / py.name)
    runtime = Path(sample) / "runtime"
    for name in sorted(os.listdir(runtime)):
        shutil.copy2(runtime / name, stage / name)
    shutil.copy2(worker_src, stage / "_a03_worker.py")
    return stage


def run_side(stage, sample, out_dir, label):
    """python3 -I 隔离模式在 stage 里跑 worker：冻结钟＋隔离 HOME＋TZ。"""
    meta = json.loads((Path(sample) / "meta.json").read_text(encoding="utf-8"))
    out_file = Path(out_dir) / f"side-{label}.json"
    env = {
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "HOME": str(Path(sample) / "home"),
        "USERPROFILE": str(Path(sample) / "home"),
        "TZ": meta["tz"],
        "TMPDIR": str(out_dir),
        "TEMP": str(out_dir),
        "TMP": str(out_dir),
        "PYTHONDONTWRITEBYTECODE": "1",
        "SYSTEMROOT": os.environ.get("SYSTEMROOT", ""),   # Windows 子进程启动需要；POSIX 空串无害
    }
    if os.name != "nt":
        env.pop("SYSTEMROOT")
    proc = subprocess.run(
        [sys.executable, "-I", str(stage / "_a03_worker.py"),
         "--stage", str(stage), "--home", env["HOME"], "--now", meta["fixed_now_local"],
         "--out", str(out_file)],
        cwd=str(out_dir), env=env, capture_output=True, timeout=300)
    if proc.returncode != 0 or not out_file.exists():
        return {"error": f"worker exit={proc.returncode} stderr={proc.stderr.decode('utf-8', 'replace')[:800]}"}
    return json.loads(out_file.read_text(encoding="utf-8"))


def projection(snap):
    """四卡与拆分的固定投影（旧树缺字段记 <missing>，差异如实呈现）。"""
    today = snap.get("today") if isinstance(snap, dict) else None
    session = snap.get("session") if isinstance(snap, dict) else None
    lt = snap.get("last_turn") if isinstance(snap, dict) else None
    proj = snap.get("project") if isinstance(snap, dict) else None
    ap = snap.get("all_projects") if isinstance(snap, dict) else None
    pick = (lambda obj: {k: (obj or {}).get(k, "<missing>") for k in TOKEN_KEYS})
    return {
        "last_turn": lt if lt is not None else "<missing>",
        "session": session if session is not None else "<missing>",
        "today": today if today is not None else "<missing>",
        "project": proj if proj is not None else "<missing>",
        "all_projects_totals": pick(ap),
        "all_projects_models": (ap or {}).get("models", "<missing>"),
        "all_projects_projects": (ap or {}).get("projects", "<missing>"),
        "today_models": (today or {}).get("models", "<missing>"),
        "token_split": {"today": pick(today), "session": pick(session), "last_turn": pick(lt),
                        "project": pick(proj)},
    }


def side_report(tree, sample, stage, side_json, sample_files):
    """单侧事实：CLI 输出投影＋配置未知字段＋假密钥＋偏好＋主题摘要。"""
    tree = Path(tree).resolve()
    sample = Path(sample)
    snap = side_json.get("snapshot")
    config_keys = sorted(sample_files["config_keys"]) + sorted(sample_files["second_config_keys"])
    prefs = {k: v for k, v in sample_files["prefs"].items()
             if not k.startswith(fixture.HEARTBEAT_KEY_PREFIXES)}
    report = {
        "cli_error": side_json.get("error"),
        "exit": side_json.get("exit"),
        "projection": projection(snap) if isinstance(snap, dict) else None,
        "paths": side_json.get("paths"),
        "host_line": side_json.get("host_line"),
        "effective_config": side_json.get("effective_config"),
        "config_keys_known": config_keys_known_by_tree(tree, config_keys),
        "quota_secrets": {"sha256": sample_files["secrets_sha256"], "mode": oct(sample_files["secrets_mode"])},
        "zusage3_prefs_sample": prefs,
        "zusage3_inventory": sorted(scan_tree_keys(tree)),
        "theme_digest": sample_files["theme_digest"],
        "runtime_config_sha256": sample_files["config_sha256"],
        "plugin_update_sha256": sample_files["plugin_update_sha256"],
    }
    return report


def sample_facts(sample):
    sample = Path(sample)
    runtime = sample / "runtime"
    secrets = runtime / "quota-secrets.json"
    prefs = json.loads((sample / "renderer-prefs.json").read_text(encoding="utf-8"))
    config = json.loads((runtime / "config.json").read_text(encoding="utf-8"))
    second = json.loads((sample / "home" / ".zcode" / "zcode-token-usage-statusbar" / "config.json").read_text(encoding="utf-8"))
    return {
        "secrets_sha256": sha256_file(secrets),
        "secrets_mode": os.stat(secrets).st_mode & 0o777,
        "config_sha256": sha256_file(runtime / "config.json"),
        "plugin_update_sha256": sha256_file(runtime / "plugin-update.json"),
        "theme_digest": dir_digest(sample / "userData" / "raxbox-theme"),
        "prefs": prefs,
        "config_keys": sorted(config),
        "second_config_keys": sorted(second),
    }


def diff_sides(old_report, new_report):
    """两侧报告对比：快照全树差异＋投影差异＋侧车逐项差异。"""
    diffs = {}
    old_snap = (old_report.get("projection") is not None)
    if not old_snap or new_report.get("projection") is None:
        diffs["cli_error"] = {"old": _short(old_report.get("cli_error")), "new": _short(new_report.get("cli_error"))}
        return diffs
    for key in ("projection", "paths", "host_line", "effective_config", "config_keys_known",
                "quota_secrets", "zusage3_prefs_sample", "zusage3_inventory", "theme_digest",
                "runtime_config_sha256", "plugin_update_sha256"):
        d = canon_diff({key: old_report[key]}, {key: new_report[key]})
        if d:
            diffs[key] = d
    return diffs


def run(old_tree, new_tree, sample, out, keep_stage=False, sample_new=None):
    """两侧各用一份样本：默认同一样本（--sample）；给 sample_new 时新树改用它
    （阳性对照：完整样本 vs 故意改坏样本，四类坏点都必须报差异）。"""
    old_tree, new_tree = Path(old_tree).resolve(), Path(new_tree).resolve()
    sample_old, sample_new = Path(sample).resolve(), Path(sample_new).resolve() if sample_new else None
    worker_src = Path(__file__).resolve().parent / "rename_data_worker.py"
    tmp = tempfile.mkdtemp(prefix="a03-diff-")
    try:
        reports = {}
        for label, tree, samp in (("old", old_tree, sample_old), ("new", new_tree, sample_new or sample_old)):
            facts = sample_facts(samp)
            stage = stage_tree(tree, samp, worker_src, tmp, label)
            side = run_side(stage, samp, tmp, label)
            reports[label] = side_report(tree, samp, stage, side, facts)
        diffs = diff_sides(reports["old"], reports["new"])
        meta = json.loads((sample_old / "meta.json").read_text(encoding="utf-8"))
        result = {
            "schema": 1,
            "old_tree": old_tree.name, "new_tree": new_tree.name,
            "sample": {"tz": meta["tz"], "fixed_now_local": meta["fixed_now_local"],
                       "new_sample_used": bool(sample_new)},
            "equal": not diffs,
            "diff": diffs,
            "counts": {"diff_entries": sum(len(v) if isinstance(v, list) else 1 for v in diffs.values())},
            "sides": reports,
        }
        result = redact_result(result, sample_old, sample_new)
    finally:
        if keep_stage:
            print(f"stage kept: {tmp}")
        else:
            shutil.rmtree(tmp, ignore_errors=True)
    Path(out).resolve().parent.mkdir(parents=True, exist_ok=True)
    Path(out).write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
    return 0 if not diffs else 1


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--old", required=True, help="旧树根（如 v1.5.44 解包目录或 BASE 工作树）")
    ap.add_argument("--new", required=True, help="新树根")
    ap.add_argument("--sample", required=True, help="rename_data_fixture.build_sample 铺出的样本目录（旧树侧）")
    ap.add_argument("--sample-new", default=None, help="新树侧样本目录（缺省与 --sample 相同；阳性对照时给改坏样本）")
    ap.add_argument("--out", required=True, help="JSON 报告输出路径")
    ap.add_argument("--keep-stage", action="store_true", help="保留临时 stage 目录（排障用）")
    args = ap.parse_args(argv)
    return run(args.old, args.new, args.sample, args.out, keep_stage=args.keep_stage, sample_new=args.sample_new)


if __name__ == "__main__":
    sys.exit(main())
