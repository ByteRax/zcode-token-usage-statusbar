#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 skill/zcode-statusbar-install/ 打成独立发布资产（zip + manifest）。

- 产物默认写到 dist/（已在 .gitignore，不入库）；--out-dir 可改。正式发布是把这两份
  产物连同 skill/bootstrap/skill-bootstrap.py 作为 Release 资产上传（步骤见
  docs/SKILL-INSTALL.md）；本脚本不创建 Release、不联网。
- 条目白名单 ALLOWED 必须与 skill/bootstrap/skill-bootstrap.py 的 ALLOWED/REQUIRED
  完全一致：tests/test_skill_asset.py 锁两处集合一致，漏同步会红。
- --check：在内存重建产物并与输出目录里的现有产物逐字节比对，不写任何文件。
  zip 用固定时间戳与固定权限位，重打包逐字节可复现。
Python 3.8+，零第三方依赖。
"""
import argparse, hashlib, importlib.util, io, json, re, sys, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / "skill" / "zcode-statusbar-install"
BOOTSTRAP = ROOT / "skill" / "bootstrap" / "skill-bootstrap.py"
PREFIX = "zcode-statusbar-install/"
# 与 skill/bootstrap/skill-bootstrap.py 的 ALLOWED/REQUIRED 同源（tests/test_skill_asset.py 锁定）
ALLOWED = ("SKILL.md", "agents/openai.yaml", "references/install.md",
           "references/maintenance.md", "references/release.json")
ALLOWED_DIRS = tuple(sorted({
    p.as_posix() for rel in ALLOWED for p in Path(rel).parents if p.as_posix() != "."
}))
ZIP_NAME = "zcode-statusbar-install-skill.zip"
MANIFEST_NAME = "zcode-statusbar-install-skill.manifest.json"
# 仓库全名取自同目录 repo_identity.py 单点常量；仓库名翻转只改那一处。
_repo_identity_spec = importlib.util.spec_from_file_location(
    "_repo_identity", Path(__file__).with_name("repo_identity.py"))
_repo_identity = importlib.util.module_from_spec(_repo_identity_spec)
_repo_identity_spec.loader.exec_module(_repo_identity)
REPOSITORY = _repo_identity.GITHUB_REPOSITORY
ZIP_DATE = (2026, 1, 1, 0, 0, 0)


def collect(src=None):
    src = Path(src) if src is not None else SRC
    if src.is_symlink() or not src.is_dir():
        raise SystemExit("skill source directory missing: %s" % src)
    allowed_files = set(ALLOWED)
    allowed_dirs = set(ALLOWED_DIRS)
    symlinks = []
    unexpected = []
    for p in src.rglob("*"):
        rel = p.relative_to(src).as_posix()
        if p.is_symlink():
            symlinks.append(rel)
        elif p.is_dir():
            if rel not in allowed_dirs:
                unexpected.append(rel + "/")
        elif p.is_file():
            if rel not in allowed_files:
                unexpected.append(rel)
        else:
            unexpected.append(rel)
    if symlinks:
        raise SystemExit("unexpected symlinks in skill source: " + ", ".join(sorted(symlinks)))
    if unexpected:
        raise SystemExit("unexpected entries in skill source: " + ", ".join(sorted(unexpected)))
    found = {}
    for rel in ALLOWED:
        path = src / rel
        if path.is_symlink() or not path.is_file():
            raise SystemExit("missing skill entry: " + rel)
        found[rel] = path.read_bytes()
    meta = json.loads(found["references/release.json"].decode("utf-8"))
    if meta.get("schemaVersion") != 1 or meta.get("name") != PREFIX[:-1] \
            or meta.get("repository") != REPOSITORY \
            or not re.fullmatch(r"\d+\.\d+\.\d+", str(meta.get("version", ""))):
        raise SystemExit("bad references/release.json metadata")
    if not found["SKILL.md"].startswith(b"---\nname: zcode-statusbar-install\n"):
        raise SystemExit("SKILL.md frontmatter name mismatch")
    return found


def build_zip(entries):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for rel in sorted(entries):
            info = zipfile.ZipInfo(PREFIX + rel, ZIP_DATE)
            info.external_attr = 0o644 << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, entries[rel])
    return buffer.getvalue()


def build_manifest(zip_bytes, entries, bootstrap_bytes):
    release = json.loads(entries["references/release.json"].decode("utf-8"))
    return {
        "schemaVersion": 1,
        "repository": REPOSITORY,
        "status": "pending-release",
        "tag": None,
        "skillVersion": release["version"],
        "source": "skill/zcode-statusbar-install",
        "assets": {
            "skill": {"name": ZIP_NAME, "sha256": hashlib.sha256(zip_bytes).hexdigest(),
                      "bytes": len(zip_bytes)},
            "bootstrap": {"name": "skill-bootstrap.py",
                          "sha256": hashlib.sha256(bootstrap_bytes).hexdigest(),
                          "bytes": len(bootstrap_bytes)},
        },
        "entries": [{"path": rel, "bytes": len(entries[rel])} for rel in sorted(entries)],
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true",
                        help="rebuild in memory and byte-compare with the output dir; write nothing")
    parser.add_argument("--out-dir", type=Path, default=ROOT / "dist")
    args = parser.parse_args(argv)
    entries = collect()
    bootstrap_bytes = BOOTSTRAP.read_bytes()
    zip_bytes = build_zip(entries)
    manifest = build_manifest(zip_bytes, entries, bootstrap_bytes)
    manifest_bytes = (json.dumps(manifest, ensure_ascii=False, indent=1, sort_keys=True)
                      + "\n").encode("utf-8")
    out_dir = args.out_dir
    if args.check:
        problems = []
        for name, payload in ((ZIP_NAME, zip_bytes), (MANIFEST_NAME, manifest_bytes)):
            path = out_dir / name
            if not path.is_file():
                problems.append("missing %s (run without --check first)" % name)
            elif path.read_bytes() != payload:
                problems.append("%s does not match the current skill source" % name)
        if problems:
            print("\n".join(problems), file=sys.stderr)
            return 1
        print(json.dumps({"check": "ok", "outDir": str(out_dir),
                          "sha256": manifest["assets"]["skill"]["sha256"]},
                         ensure_ascii=False))
        return 0
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / ZIP_NAME).write_bytes(zip_bytes)
    (out_dir / MANIFEST_NAME).write_bytes(manifest_bytes)
    print(json.dumps({"built": [ZIP_NAME, MANIFEST_NAME], "outDir": str(out_dir),
                      "skillVersion": manifest["skillVersion"], "status": manifest["status"],
                      "sha256": manifest["assets"]["skill"]["sha256"],
                      "bytes": manifest["assets"]["skill"]["bytes"]},
                     ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
