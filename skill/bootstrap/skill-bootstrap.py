#!/usr/bin/env python3
"""Install the verified standalone skill archive only. No network, no ASAR changes.

Python >=3.8. Default validation-only; --apply explicitly enables skill-directory
writes. Standalone by design: this helper runs on end-user machines (optionally via
the host's managed zcode-python) where this repository's runtime_lock.py is absent,
so the bounded temporary-name helper below mirrors runtime_lock.bounded_mkstemp
semantics locally instead of importing it or using stdlib tempfile.mkdtemp —
stdlib's mkdtemp swallows PermissionError behind os.access on Windows protected
directories and retries TMP_MAX times; here a single os.mkdir attempt fails fast on
PermissionError and only FileExistsError retries, at most 16 attempts.
"""
import argparse, errno, hashlib, io, json, os, re, shutil, stat, sys, zipfile
from pathlib import Path
NAME='zcode-statusbar-install'; REPO='ByteRax/zcode-token-usage-statusbar'; MAX=1024*1024
ATTEMPTS=16
ALLOWED={'SKILL.md','agents/openai.yaml','references/install.md','references/maintenance.md','references/release.json'}
REQUIRED=set(ALLOWED)
ALLOWED_DIRS={p.as_posix() for n in ALLOWED for p in Path(n).parents if p.as_posix()!='.'}

def _is_darwin_sys_alias(p):
    return sys.platform=='darwin' and str(p) in ('/tmp','/var','/etc') and p.is_symlink() and os.readlink(str(p))=='private'+str(p)

def _check_root_ancestors(root):
    raw=root if root.is_absolute() else Path.cwd()/root
    for a in (raw,)+tuple(raw.parents):
        if a.is_symlink() and not (a!=raw and _is_darwin_sys_alias(a)):
            raise ValueError('Skill directory symlink is not allowed')
    return raw

def bounded_dir(parent, prefix):
    """Race-safe scratch/backup directory name without tempfile.mkdtemp (see module doc)."""
    for _ in range(ATTEMPTS):
        candidate=parent/(prefix+os.urandom(8).hex())
        try:
            candidate.mkdir(mode=0o700)
            return candidate
        except FileExistsError:
            continue
    raise FileExistsError(errno.EEXIST,'No usable temporary directory name found')

def validate(path, digest):
    if not re.fullmatch(r'[a-fA-F0-9]{64}',digest):raise ValueError('Expected trusted SHA-256')
    if path.is_symlink() or not path.is_file():raise ValueError('Archive must be a regular file')
    if path.stat().st_size>MAX:raise ValueError('Archive exceeds cap')
    # Hash and parse the same immutable byte buffer (avoids verify/reopen race).
    raw=path.read_bytes()
    if len(raw)>MAX or hashlib.sha256(raw).hexdigest()!=digest.lower():raise ValueError('Skill archive hash mismatch')
    result={};seen=set()
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        if len(z.infolist())>32 or sum(f.file_size for f in z.infolist())>MAX:raise ValueError('ZIP limits')
        for f in z.infolist():
            n=f.filename;kind=stat.S_IFMT(f.external_attr>>16)
            if f.is_dir():
                if n not in (NAME+'/',NAME+'/agents/',NAME+'/references/'):raise ValueError('Unexpected directory')
                if kind not in (0,stat.S_IFDIR) or n.casefold() in seen or f.flag_bits&1:raise ValueError('Unsafe directory')
                seen.add(n.casefold());continue
            prefix=NAME+'/'
            if not n.startswith(prefix) or n[len(prefix):] not in ALLOWED or n.casefold() in seen or kind not in (0,stat.S_IFREG) or f.flag_bits&1 or f.compress_type not in (zipfile.ZIP_STORED,zipfile.ZIP_DEFLATED):raise ValueError('Unsafe or unexpected skill entry')
            seen.add(n.casefold())
            # Bounded read: trust neither a lying central-directory size nor the local header
            # (a ~5KB archive can claim 10B and decompress to megabytes); read at most the declared size + 1.
            with z.open(f) as fp:data=fp.read(f.file_size+1)
            if len(data)!=f.file_size:raise ValueError('Size mismatch')
            result[n[len(prefix):]]=data
    if set(result)!=REQUIRED:raise ValueError('Missing skill entry')
    for data in result.values():data.decode('utf-8')
    if not result['SKILL.md'].startswith(b'---\nname: zcode-statusbar-install\n'):raise ValueError('Wrong skill name')
    meta=json.loads(result['references/release.json'])
    if not isinstance(meta,dict):raise ValueError('Bad release metadata')
    if meta.get('schemaVersion')!=1 or meta.get('name')!=NAME or meta.get('repository')!=REPO or not re.fullmatch(r'\d+\.\d+\.\d+',str(meta.get('version',''))):raise ValueError('Bad release metadata')
    return result,meta

def install(path,digest,root,apply=False,update=False):
    data,meta=validate(path,digest)
    result={'validated':True,'version':meta['version'],'sha256':digest.lower(),'applied':False}
    if not apply:return result
    # Reject symlinks anywhere along root's ancestor chain (not just root and root.parent).
    # On Windows, rely on ancestor is_symlink() and skip string comparison against resolve()
    # so drive/path casing and 8.3 short names do not false-positive (NTFS junctions in Py3.8 are not promised).
    raw=_check_root_ancestors(root)
    raw.mkdir(parents=True,exist_ok=True)
    _check_root_ancestors(raw)
    resolved=raw.resolve()
    if os.name=='posix':
        norm=os.path.normpath(str(raw));expected=norm
        if sys.platform=='darwin':
            for prefix in ('/tmp','/var','/etc'):
                if norm.startswith(prefix+'/') and _is_darwin_sys_alias(Path(prefix)):
                    expected='/private'+norm;break
        if str(resolved)!=expected:raise ValueError('Skill directory symlink is not allowed')
    root=resolved;dest=root/NAME;lock=root/('.'+NAME+'.lock')
    # 上次安装被硬杀（断电/SIGKILL）会留下锁：点名词路径给可行动诊断；不自动删除是既有纪律
    try:fd=os.open(str(lock),os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
    except FileExistsError:raise SystemExit('install lock exists (previous install was killed?): '+str(lock)+' - confirm no concurrent install, delete it manually, retry')
    os.close(fd)
    stage=backup=None
    try:
        if any(x.name.casefold()==NAME.casefold() and x.name!=NAME for x in root.iterdir()):raise ValueError('Case collision')
        if dest.is_symlink() or (dest.exists() and not dest.is_dir()):raise ValueError('Unsafe destination')
        if dest.exists():
            # Never overwrite unrelated trees. An explicit update may replace
            # a known skill only if all installed entries are regular files/allowed dirs, no extras; preserve the old tree as rollback.
            paths=list(dest.rglob('*'))
            if any(p.is_symlink() or not (p.is_file() or p.is_dir()) for p in paths):raise ValueError('Unsafe installed skill')
            installed_dirs={p.relative_to(dest).as_posix() for p in paths if p.is_dir()}
            if installed_dirs - ALLOWED_DIRS:raise ValueError('Unmanaged existing skill; manual review required')
            installed={p.relative_to(dest).as_posix():p.read_bytes() for p in paths if p.is_file()}
            if installed==data:return {**result,'applied':True,'status':'already-current','path':str(dest)}
            if set(installed)!=REQUIRED:raise ValueError('Unmanaged existing skill; manual review required')
            try:old=json.loads(installed['references/release.json'].decode('utf-8'))
            except (UnicodeDecodeError,json.JSONDecodeError):raise ValueError('Unmanaged existing skill; manual review required') from None
            if not isinstance(old,dict) or old.get('name')!=NAME or old.get('repository')!=REPO:raise ValueError('Unmanaged existing skill; manual review required')
            old_ver=old.get('version')
            if not isinstance(old_ver,str) or not re.fullmatch(r'\d+\.\d+\.\d+',old_ver):raise ValueError('Unmanaged existing skill; manual review required')
            if not update:raise ValueError('Update requires explicit --update')
            def version(v):return tuple(map(int,v.split('.')))
            if version(old_ver)>=version(meta['version']):raise ValueError('No automatic downgrade or same-version overwrite')
        stage=bounded_dir(root,'.'+NAME+'-stage-')
        for n,b in data.items():
            target=stage/n;target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(b)
        if dest.exists():
            backup=bounded_dir(root,'.'+NAME+'-backup-');backup.rmdir();os.replace(str(dest),str(backup))
        try:os.replace(str(stage),str(dest))
        except Exception as exc:
            if backup and backup.exists() and not dest.exists():
                try:os.replace(str(backup),str(dest))
                except Exception as rb_exc:raise OSError(f'Install replace failed ({exc}) and rollback failed ({rb_exc}); rollback backup preserved at {backup}') from rb_exc
            raise
        # Keep old managed tree as rollback evidence on update. Recovery after hard crash
        # is deliberately manual: do not delete stale locks or backups automatically.
        return {**result,'applied':True,'status':'installed','path':str(dest),'backup':str(backup) if backup else None}
    finally:
        if stage and stage.exists():shutil.rmtree(stage)
        lock.unlink(missing_ok=True)

def main():
    a=argparse.ArgumentParser();a.add_argument('archive',type=Path);a.add_argument('--sha256',required=True);a.add_argument('--skills-dir',type=Path,default=Path.home()/'.zcode'/'skills');a.add_argument('--apply',action='store_true');a.add_argument('--update',action='store_true');x=a.parse_args();print(json.dumps(install(x.archive,x.sha256,x.skills_dir,x.apply,x.update),ensure_ascii=False,indent=2))
if __name__=='__main__':main()
