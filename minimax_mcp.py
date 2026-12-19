"""MiniMax Code status bar and historical reports over UTF-8 JSON lines."""

import hashlib
import http.client
import json
import math
import os
import re
import shutil
import socket
import stat
import subprocess
import sys
import time
from contextlib import closing
from pathlib import Path

from minimax_usage import MAX_REPORT_DAYS, RANK_GROUPS, RANK_SORTS


SCOPES = ("session", "today", "models", "git", "quota", "dashboard", "speed", "hover", "insights", "resources")
INSIGHT_ARGS = {
    'show_cost': {'type': 'boolean'},
    'project_id': {'type': 'string', 'pattern': '^[1-9][0-9]{0,18}$', 'description': 'Exact local project ID, as decimal text. Insights only.'},
    'session_exact': {'type': 'string', 'minLength': 1, 'maxLength': 256,
                      'description': 'Filter insights by a complete, case-sensitive session ID. Keeps the current session_id and range.'},
    'agent_exact': {'type': 'string', 'minLength': 1, 'maxLength': 256,
                    'description': 'Exact SDK child agent ID (child session ID). May be combined with its verified root session_exact.'},
    'main_only': {'type': 'boolean', 'enum': [True],
                  'description': 'Only verified root-session turns. Cannot be combined with agent_exact.'},
    'turn_exact': {'type': 'string', 'minLength': 1, 'maxLength': 256,
                   'description': 'Exact turn ID. Combine with session_exact to select one session.'},
    'group': {'type': 'string', 'enum': list(RANK_GROUPS)},
    'sort': {'type': 'string', 'enum': list(RANK_SORTS)},
    'direction': {'type': 'string', 'enum': ['asc', 'desc']},
    'offset': {'type': 'integer', 'minimum': 0, 'maximum': 2**53 - 1},
    'models': {'type': 'array', 'maxItems': 32, 'items': {'type': ['string', 'null'], 'maxLength': 256}},
    'snapshot': {'type': 'object', 'additionalProperties': False, 'required': ['since_ms', 'until_ms', 'max_id'],
                 'properties': {key: {'type': 'integer', 'minimum': 0, 'maximum': 2**53 - 1}
                                for key in ('since_ms', 'until_ms', 'max_id', 'max_message_id', 'sampled_at_ms')}},
    'range': {'type': 'string', 'enum': ['all', 'session', 'project', 'turn', 'previous_turn']},
    'start_date': {'type': 'string', 'pattern': '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'},
    'end_date': {'type': 'string', 'pattern': '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'},
    'days': {'type': 'integer', 'minimum': 1, 'maximum': MAX_REPORT_DAYS},
    'search': {'type': 'string', 'maxLength': 128},
    'limit': {'type': 'integer', 'minimum': 1, 'maximum': 50},
    'after': {'type': 'array', 'minItems': 2, 'maxItems': 2,
              'items': {'type': 'integer', 'minimum': 0, 'maximum': 2**53 - 1}},
}
COUNTS = ("total_tokens", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens")
DASHBOARD_DISPLAY = {
    'show_cost': {'type': 'boolean'},
    'currency': {'type': 'string', 'enum': ['USD', 'CNY']},
    'exchange_rate': {'type': ['number', 'null'], 'exclusiveMinimum': 0, 'maximum': 1000000},
}
NATIVE_METRICS = {
    "turn": (*COUNTS, "status", "duration_ms"), "session": COUNTS,
    "tools": ("total", "main", "agents", "errors", "denied", "groups", "results", "timed", "milliseconds", "group_count", "order"),
    "context": ("percent", "used", "limit", "breakdown", "show_tips"),
    "cache": ("percent", "input_tokens", "cache_read_tokens", "cache_write_tokens"),
    "model": ("model", "last_model"),
}
TOOL = {
    "name": "usage_summary",
    "description": f"Read MiniMax Code usage, decode speed, dashboard, local resources, bound Git or opt-in M Plan. Resources accepts only scope, session_id and optional workspace_drive; dashboard also accepts workspace_drive. workspace_drive is a drive letter such as D:, never a path. Only insights accepts days or inclusive start_date/end_date (local, max {MAX_REPORT_DAYS} days), range, project_id, session_exact, agent_exact, main_only, turn_exact, search (also matches project display names), limit and after [ts,id].",
    "inputSchema": {
        "type": "object", "additionalProperties": False,
        "required": ["scope", "session_id"],
        "properties": {
            "scope": {"type": "string", "enum": list(SCOPES)},
            "session_id": {"type": "string", "minLength": 1, "maxLength": 256},
            "workspace_drive": {"type": "string", "pattern": "^[A-Za-z]:$",
                                "description": "Optional workspace drive letter such as D:, not a path. resources and dashboard only."},
            **INSIGHT_ARGS,
            **DASHBOARD_DISPLAY,
            "metrics": {"type": "object", "additionalProperties": False,
                        "description": "Local status bar event counters for scope hover only.",
                        "properties": {key: {"type": "object", "additionalProperties": False,
                                             "properties": {name: {} for name in fields}}
                                       for key, fields in NATIVE_METRICS.items()}},
        },
    },
}
HISTORY_TOOL = {
    'name': 'token_usage',
    'description': ('Read local MiniMax usage. current requires session_id. Other scopes: today, week, '
                    f'days:N, models[:days] (1–{MAX_REPORT_DAYS} local days), sessions[:N], session:<exact ID>, workspace:<numeric project ID>. '
                    'insights requires session_id, optional range, project_id, session_exact, agent_exact, main_only, turn_exact, days or inclusive start_date/end_date, search (also matches project display names), limit, after [ts,id].'),
    'inputSchema': {'type': 'object', 'additionalProperties': False, 'properties': {
        'scope': {'type': 'string', 'minLength': 1, 'maxLength': 264},
        'session_id': TOOL['inputSchema']['properties']['session_id'],
        'host': {'type': 'string', 'enum': ['minimax', 'mcode']}, **INSIGHT_ARGS,
    }},
}
PLAN_HOSTS = {"cn": "api.minimax.cn", "io": "api.minimax.io"}
PLAN_PATH = "/backend/account/token_plan/remains_percent"
PLAN_TTL_MS = 30000
_plan_cache = None


class Unavailable(Exception):
    """Only fixed public error codes may leave the process."""


def _now_ms():
    return time.time_ns() // 1000000


def _plan_windows(body):
    base = body.get("base_resp") if isinstance(body, dict) else None
    code = base.get("status_code") if isinstance(base, dict) else None
    if code in (1016, 1003, "1016", "1003"):
        raise Unavailable(f"quota_{code}")
    if isinstance(code, bool) or code not in (0, "0"):
        raise Unavailable("quota_response_error")
    payload = body.get("data") if isinstance(body.get("data"), dict) else body
    rows = payload.get("model_remains")
    if not isinstance(rows, list):
        raise Unavailable("quota_invalid")
    general = next((row for row in rows if isinstance(row, dict) and row.get("model_name") == "general"), None)
    if not general:
        raise Unavailable("quota_no_general")
    windows = {}
    for name, prefix, end in (("five_hour", "current_interval_", "end_time"),
                              ("weekly", "current_weekly_", "weekly_end_time")):
        status = general.get(prefix + "status")
        used = general.get(prefix + "used_percent")
        if type(status) is not int or status not in (1, 2):
            continue
        if not re.fullmatch(r"[0-9]{1,3}(?:\.[0-9]+)?%?", str(used)):
            continue
        percent = float(str(used).rstrip("%"))
        if percent > 100:
            continue
        reset = general.get(end)
        if type(reset) is not int or reset <= 0:
            reset = None
        windows[name] = {"used_percent": percent, "status": status, "reset_ms": reset}
    if not windows:
        raise Unavailable("quota_no_window")
    return windows


def _fetch_plan(host, key):
    try:
        with closing(http.client.HTTPSConnection(host, timeout=4)) as connection:
            connection.request("GET", PLAN_PATH, headers={"Authorization": "Bearer " + key,
                                                         "Accept": "application/json"})
            with connection.getresponse() as response:
                if 300 <= response.status < 400:
                    raise Unavailable("quota_redirect")
                if response.status != 200:
                    raise Unavailable("quota_http_error")
                content = response.read(262145)
                if len(content) > 262144:
                    raise Unavailable("quota_invalid")
                return _plan_windows(json.loads(content.decode("utf-8")))
    except (socket.timeout, TimeoutError):
        raise Unavailable("quota_timeout") from None
    except (OSError, http.client.HTTPException):
        raise Unavailable("quota_network_error") from None
    except (ValueError, RecursionError):
        raise Unavailable("quota_invalid") from None


def _quota(session_id):
    global _plan_cache
    if os.environ.get("ZUSAGE_MINIMAX_QUOTA") != "1":
        raise Unavailable("quota_disabled")
    region = os.environ.get("ZUSAGE_MINIMAX_REGION")
    if region not in PLAN_HOSTS:
        raise Unavailable("quota_region_required")
    key = os.environ.get(f"ZUSAGE_MINIMAX_{region.upper()}_KEY", "")
    if not re.fullmatch(r"[!-~]+", key):
        raise Unavailable("quota_key_required")
    identity = (session_id, region, hashlib.sha256(key.encode("ascii")).digest())
    if _plan_cache:
        previous, cached_at, expires, data = _plan_cache
        if previous == identity and cached_at <= _now_ms() < expires:
            return data, cached_at
        _plan_cache = None
    data = _fetch_plan(PLAN_HOSTS[region], key)
    observed = _now_ms()
    expires = min([observed + PLAN_TTL_MS] + [window["reset_ms"] for window in data.values()
                                             if window["reset_ms"] is not None])
    _plan_cache = (identity, observed, expires, data)
    return data, observed


_GIT_REPO_LIMIT = 8
_GIT_REPO_ENV = 'ZUSAGE_MINIMAX_GIT_REPOS'
_GIT_FAILURES = (OSError, RuntimeError, ValueError, subprocess.SubprocessError, Unavailable)


def _local_path(path, boundary=None):
    if not path.is_absolute() or path.as_posix().startswith('//') or '..' in path.parts:
        raise Unavailable('git_unavailable')
    if boundary is not None and path != boundary and boundary not in path.parents:
        raise Unavailable('git_unavailable')
    if os.name == 'nt' and boundary is None:
        import ctypes
        if ctypes.windll.kernel32.GetDriveTypeW(path.anchor) not in (2, 3, 6):
            raise Unavailable('git_unavailable')
    current = boundary or Path(path.anchor)
    for part in path.relative_to(current).parts:
        current /= part
        metadata = current.lstat()
        if stat.S_ISLNK(metadata.st_mode) or getattr(metadata, 'st_file_attributes', 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise Unavailable('git_unavailable')
    if path.resolve(strict=True) != path:
        raise Unavailable('git_unavailable')
    return path


def _git_pointer(path, prefix='', boundary=None):
    _local_path(path, boundary)
    if not path.is_file() or path.stat().st_size > 8192:
        return None
    text = path.read_text(encoding='utf-8').rstrip('\r\n')
    if not text.startswith(prefix) or not text[len(prefix):] or not text[len(prefix):].isprintable():
        return None
    target = Path(text[len(prefix):])
    if target.as_posix().startswith('//') or (target.drive and not target.is_absolute()):
        return None
    return _local_path(Path(os.path.normpath(path.parent / target)), boundary)


def _bound_git_dir(root, boundary=None):
    metadata = _local_path(root / '.git', boundary)
    if metadata.is_dir():
        return metadata
    linked = _git_pointer(metadata, 'gitdir: ', boundary)
    if (linked and linked.parent.name == 'worktrees' and linked.parent.parent.name == '.git' and linked.is_dir()
            and _git_pointer(linked / 'commondir', boundary=boundary) == linked.parent.parent
            and _git_pointer(linked / 'gitdir', boundary=boundary) == metadata):
        return linked
    return None


def _repo_names():
    raw = os.environ.get(_GIT_REPO_ENV)
    if raw is None:
        return None
    if len(raw) > 8192:
        raise Unavailable('git_unavailable')
    names = json.loads(raw)
    if not isinstance(names, list) or not 1 <= len(names) <= _GIT_REPO_LIMIT:
        raise Unavailable('git_unavailable')
    return names


def _repo_entries(root, configured):
    seen = set()
    for index, value in enumerate(configured, 1):
        if (not isinstance(value, str) or not 0 < len(value) <= 128 or not value.isprintable()
                or value.strip() != value or value.startswith(('/', '\\')) or ':' in value):
            yield f'#{index}', None
            continue
        name = Path(value.replace('\\', '/'))
        if (name.anchor or any(part.casefold() in ('.git', '..') or part.endswith((' ', '.'))
                               or re.fullmatch(r'(?i)(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?', part)
                               for part in name.parts)):
            yield f'#{index}', None
            continue
        candidate = root / name
        if candidate not in seen:
            seen.add(candidate)
            yield name.as_posix(), candidate


def _bound_root(session_id):
    if not session_id or session_id != os.environ.get('ZUSAGE_MINIMAX_GIT_SESSION'):
        return None
    try:
        configured = _repo_names()
        root = _local_path(Path(os.environ.get('ZUSAGE_MINIMAX_GIT_ROOT', '')))
        if configured is None:
            return root if _bound_git_dir(root) is not None else None
        if root.is_dir() and root != Path(root.anchor):
            return root
    except _GIT_FAILURES:
        pass
    return None


def _changes(changes):
    counts = dict(changed=0, staged=0, unstaged=0, untracked=0, conflicts=0)
    for line in changes.splitlines():
        status = line[:2]
        if len(status) != 2:
            raise Unavailable("git_unavailable")
        counts['changed'] += 1
        if status == b'??':
            counts['untracked'] += 1
        elif status in (b'DD', b'AU', b'UD', b'UA', b'DU', b'AA', b'UU'):
            counts['conflicts'] += 1
        else:
            counts['staged'] += status[:1] != b' '
            counts['unstaged'] += status[1:] != b' '
    return counts


def _branch_status(status):
    branch = revision = None
    ahead = behind = None
    changes = []
    for line in status.splitlines():
        if line.startswith(b'# branch.head '):
            branch = line[len(b'# branch.head '):].decode('utf-8')
        elif line.startswith(b'# branch.oid '):
            revision = line[len(b'# branch.oid '):]
        elif line.startswith(b'# branch.ab '):
            match = re.fullmatch(rb'# branch.ab \+([0-9]+) -([0-9]+)', line)
            if match:
                ahead, behind = map(int, match.groups())
        elif line.startswith((b'1 ', b'2 ', b'u ')):
            changes.append(line[2:4].replace(b'.', b' '))
        elif line.startswith(b'? '):
            changes.append(b'??')
    if not branch or not revision or not branch.isprintable():
        raise Unavailable('git_unavailable')
    detached = branch == '(detached)'
    if detached:
        branch = 'HEAD ' + revision[:8].decode('ascii')
    return {'branch': branch, 'detached': detached, 'ahead': ahead, 'behind': behind,
            **_changes(b'\n'.join(changes))}, revision == b'(initial)'


def _line_counts(numstat):
    added = deleted = 0
    for entry in numstat.split(b'\0'):
        if not entry:
            continue
        values = entry.split(b'\t', 2)
        if len(values) != 3:
            return None, None
        if values[:2] == [b'-', b'-']:
            continue
        if not values[0].isdigit() or not values[1].isdigit():
            return None, None
        added += int(values[0])
        deleted += int(values[1])
    return added, deleted


def _git_repository(root, boundary, deadline):
    _local_path(root, boundary)
    expected = _bound_git_dir(root, boundary)
    if expected is None:
        raise Unavailable('git_unavailable')
    common = expected if expected == root / '.git' else expected.parent.parent
    executable = shutil.which("git")
    if not executable or not Path(executable).is_absolute():
        raise Unavailable("git_unavailable")
    env = {name: os.environ[name] for name in ("PATH", "SystemRoot", "WINDIR", "TEMP", "TMP") if name in os.environ}
    env.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull, GIT_TERMINAL_PROMPT='0',
               GIT_NO_LAZY_FETCH='1', GIT_ALLOW_PROTOCOL='', GIT_OPTIONAL_LOCKS='0', GIT_ATTR_NOSYSTEM='1',
               GIT_CEILING_DIRECTORIES=str(root.parent))

    def run(*args, config_check=False):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise Unavailable('git_unavailable')
        completed = subprocess.run(
            [executable, '--no-pager', '-C', str(root), '-c', 'core.fsmonitor=false',
             '-c', 'core.hooksPath=' + os.devnull, '-c', 'core.attributesFile=' + os.devnull,
             '-c', 'core.excludesFile=' + os.devnull, '-c', 'credential.helper=',
             '-c', 'submodule.recurse=false', '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', *args],
            env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL if config_check else subprocess.PIPE,
            stderr=subprocess.DEVNULL, check=not config_check, timeout=min(2, remaining),
            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
        )
        if config_check and completed.returncode != 1:
            raise Unavailable('git_unavailable')
        return completed.stdout

    try:
        for directory in dict.fromkeys((common, expected)):
            for filename in ('HEAD', 'index', 'refs', 'packed-refs', 'objects', 'info', 'config', 'config.worktree',
                             'objects/info/alternates', 'objects/info/http-alternates', 'commondir'):
                path = directory / filename
                try:
                    _local_path(path, directory)
                except FileNotFoundError:
                    continue
                if filename.startswith('objects/info/') or (filename == 'commondir' and directory == common):
                    raise Unavailable('git_unavailable')
                if filename in ('config', 'config.worktree'):
                    if not path.is_file():
                        raise Unavailable('git_unavailable')
                    run('config', '--no-includes', '--file', str(path), '--name-only', '--get-regexp',
                        r'^(include(if)?\.|filter\.|core\.worktree$)', config_check=True)
        paths = run("rev-parse", "--show-toplevel", "--absolute-git-dir").decode("utf-8").splitlines()
        if [Path(path) for path in paths] != [root, expected]:
            raise Unavailable("git_unavailable")
        status, unborn = _branch_status(run('status', '--porcelain=v2', '--branch', '--ahead-behind',
                                            '--untracked-files=all', '--ignore-submodules=all'))
        added = deleted = None
        if not status['conflicts']:
            try:
                added, deleted = _line_counts(run('diff', '--numstat', '-z', '--no-renames', '--no-ext-diff',
                                                  '--no-textconv', '--ignore-submodules=all',
                                                  '--cached' if unborn else 'HEAD', '--'))
            except (OSError, subprocess.SubprocessError):
                pass
        return {**status, 'worktree': expected != root / '.git', 'added': added, 'deleted': deleted}
    except (OSError, subprocess.SubprocessError, ValueError, RuntimeError):
        raise Unavailable("git_unavailable") from None


def _git(session_id):
    root = _bound_root(session_id)
    if not root:
        raise Unavailable('git_unavailable')
    deadline = time.monotonic() + 10
    configured = _repo_names()
    if configured is None:
        try:
            return _git_repository(root, None, deadline)
        except _GIT_FAILURES:
            raise Unavailable('git_unavailable') from None
    repos = []
    for name, candidate in _repo_entries(root, configured):
        try:
            if candidate is None:
                raise Unavailable('git_unavailable')
            status = _git_repository(candidate, root, deadline)
            repos.append(dict(name=name, ok=True, **status))
        except _GIT_FAILURES:
            repos.append(dict(name=name, ok=False, error='git_unavailable'))
    successful = [repo for repo in repos if repo['ok']]
    if not successful:
        raise Unavailable('git_unavailable')
    totals = {}
    for key in ('changed', 'staged', 'unstaged', 'untracked', 'conflicts', 'added', 'deleted', 'ahead', 'behind'):
        values = [repo[key] for repo in successful]
        totals[key] = sum(values) if None not in values else None
    return dict(**totals, branch=successful[0]['branch'], detached=successful[0]['detached'],
                worktree=any(repo['worktree'] for repo in successful), repos=repos, repo_count=len(repos),
                success_count=len(successful), failed_count=len(repos) - len(successful))


def _cpu_percent(before, after):
    if before and after:
        idle = after[0] - before[0]
        total = after[1] - before[1]
        if total > 0 and 0 <= idle <= total:
            return round(100 * (total - idle) / total, 1)
    return None


_RESOURCE_LAST = None  # Single stdio loop, numeric samples only. No session data or background timer.
_RESOURCE_MIN_NS = 100_000_000
_RESOURCE_MAX_NS = 20_000_000_000


def _windows_ticks(kernel):
    import ctypes

    idle, kernel_time, user = ctypes.c_uint64(), ctypes.c_uint64(), ctypes.c_uint64()
    # GetSystemTimes only covers one processor group on a multi-group host.
    groups = getattr(kernel, 'GetActiveProcessorGroupCount', None)
    if groups is not None and groups() != 1:
        return None
    if kernel.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel_time), ctypes.byref(user)):
        return idle.value, kernel_time.value + user.value
    return None


def _windows_memory(kernel):
    import ctypes

    class MemoryStatus(ctypes.Structure):
        _fields_ = [('length', ctypes.c_uint32), ('load', ctypes.c_uint32),
                    ('total', ctypes.c_uint64), ('available', ctypes.c_uint64),
                    ('other', ctypes.c_uint64 * 5)]

    memory = MemoryStatus(ctypes.sizeof(MemoryStatus))
    if kernel.GlobalMemoryStatusEx(ctypes.byref(memory)):
        return memory.total, memory.available
    return None


def _windows_working_set(kernel):
    # Same PROCESS_MEMORY_COUNTERS layout as zusage._perf_serve_rss_windows.
    import ctypes
    from ctypes import wintypes

    class Counters(ctypes.Structure):
        _fields_ = [('cb', wintypes.DWORD), ('faults', wintypes.DWORD),
                    ('peak', ctypes.c_size_t), ('working_set', ctypes.c_size_t),
                    ('quotas_and_pagefile', ctypes.c_size_t * 6)]

    handle = kernel.GetCurrentProcess
    handle.argtypes = []
    handle.restype = wintypes.HANDLE
    read = getattr(kernel, 'K32GetProcessMemoryInfo', None)
    if read is None:
        read = ctypes.WinDLL('psapi', use_last_error=True).GetProcessMemoryInfo
    read.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
    read.restype = wintypes.BOOL
    counters = Counters(ctypes.sizeof(Counters))
    if read(handle(), ctypes.byref(counters), counters.cb):
        return counters.working_set
    return None


def _set_api_types(function, argtypes, restype):
    try:
        function.argtypes = argtypes
        function.restype = restype
    except (AttributeError, TypeError):
        pass


def _windows_uptime(kernel):
    import ctypes

    read = getattr(kernel, 'GetTickCount64', None)
    if read is None:
        return None
    _set_api_types(read, [], ctypes.c_uint64)
    try:
        ticks = read()
    except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
        return None
    if type(ticks) is not int or ticks < 0:
        return None
    seconds = ticks // 1000
    return seconds if 0 <= seconds < 2**53 else None


def _windows_process_count(kernel):
    import ctypes
    from ctypes import wintypes

    class ProcessEntry32W(ctypes.Structure):
        _fields_ = [
            ('dwSize', wintypes.DWORD), ('cntUsage', wintypes.DWORD),
            ('th32ProcessID', wintypes.DWORD), ('th32DefaultHeapID', ctypes.c_size_t),
            ('th32ModuleID', wintypes.DWORD), ('cntThreads', wintypes.DWORD),
            ('th32ParentProcessID', wintypes.DWORD), ('pcPriClassBase', wintypes.LONG),
            ('dwFlags', wintypes.DWORD), ('szExeFile', wintypes.WCHAR * 260),
        ]

    snapshot_fn = getattr(kernel, 'CreateToolhelp32Snapshot', None)
    if snapshot_fn is None:
        return None
    _set_api_types(snapshot_fn, [wintypes.DWORD, wintypes.DWORD], wintypes.HANDLE)
    try:
        raw = snapshot_fn(0x00000002, 0)  # TH32CS_SNAPPROCESS
    except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
        return None
    if isinstance(raw, ctypes.c_void_p):
        raw = raw.value
    if raw is None or type(raw) is not int or raw == 0 or raw in (-1, ctypes.c_void_p(-1).value):
        return None
    first = getattr(kernel, 'Process32FirstW', None)
    next_fn = getattr(kernel, 'Process32NextW', None)
    close = getattr(kernel, 'CloseHandle', None)
    _set_api_types(first, [wintypes.HANDLE, ctypes.POINTER(ProcessEntry32W)], wintypes.BOOL)
    _set_api_types(next_fn, [wintypes.HANDLE, ctypes.POINTER(ProcessEntry32W)], wintypes.BOOL)
    _set_api_types(close, [wintypes.HANDLE], wintypes.BOOL)
    entry = ProcessEntry32W()
    entry.dwSize = ctypes.sizeof(ProcessEntry32W)
    try:
        if first is None or next_fn is None or first(raw, ctypes.byref(entry)) != 1:
            return None
        count = 1
        while count < 1_000_000:
            if next_fn(raw, ctypes.byref(entry)) != 1:
                return count
            count += 1
        return None
    except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
        return None
    finally:
        if close is not None:
            try:
                close(raw)
            except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
                pass


def _windows_battery(kernel):
    import ctypes
    from ctypes import wintypes

    class PowerStatus(ctypes.Structure):
        _fields_ = [
            ('ACLineStatus', wintypes.BYTE), ('BatteryFlag', wintypes.BYTE),
            ('BatteryLifePercent', wintypes.BYTE), ('SystemStatusFlag', wintypes.BYTE),
            ('BatteryLifeTime', wintypes.DWORD), ('BatteryFullLifeTime', wintypes.DWORD),
        ]

    read = getattr(kernel, 'GetSystemPowerStatus', None)
    if read is None:
        return None, None, None
    _set_api_types(read, [ctypes.POINTER(PowerStatus)], wintypes.BOOL)
    status = PowerStatus()
    try:
        if read(ctypes.byref(status)) != 1:
            return None, None, None
    except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
        return None, None, None
    flag, percent, ac = status.BatteryFlag, status.BatteryLifePercent, status.ACLineStatus
    if type(flag) is not int or type(percent) is not int or type(ac) is not int:
        return None, None, None
    if flag == 255 or (flag & 128) or not 0 <= percent <= 100:
        return None, None, None
    plugged = ac if ac in (0, 1) else None
    charging = 1 if flag & 8 else 0
    return percent, plugged, charging


def _windows_process_io(kernel):
    import ctypes
    from ctypes import wintypes

    class IoCounters(ctypes.Structure):
        _fields_ = [
            ('read_operations', ctypes.c_uint64), ('write_operations', ctypes.c_uint64),
            ('other_operations', ctypes.c_uint64), ('read_bytes', ctypes.c_uint64),
            ('write_bytes', ctypes.c_uint64), ('other_bytes', ctypes.c_uint64),
        ]

    read = getattr(kernel, 'GetProcessIoCounters', None)
    current = getattr(kernel, 'GetCurrentProcess', None)
    if read is None or current is None:
        return None, None
    _set_api_types(current, [], wintypes.HANDLE)
    _set_api_types(read, [wintypes.HANDLE, ctypes.POINTER(IoCounters)], wintypes.BOOL)
    counters = IoCounters()
    try:
        if read(current(), ctypes.byref(counters)) != 1:
            return None, None
    except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
        return None, None
    read_bytes = counters.read_bytes if type(counters.read_bytes) is int and 0 <= counters.read_bytes < 2**53 else None
    write_bytes = counters.write_bytes if type(counters.write_bytes) is int and 0 <= counters.write_bytes < 2**53 else None
    return read_bytes, write_bytes


_PDH_IO_STATE = None
_PDH_GPU_STATE = None
_PDH_FMT_DOUBLE = 0x00000200
_PDH_MORE_DATA = 0x800007D2
_PDH_DISK_READ = r'\PhysicalDisk(_Total)\Disk Read Bytes/sec'
_PDH_DISK_WRITE = r'\PhysicalDisk(_Total)\Disk Write Bytes/sec'
_PDH_NET_RX = r'\Network Interface(*)\Bytes Received/sec'
_PDH_NET_TX = r'\Network Interface(*)\Bytes Sent/sec'
_PDH_GPU_WILDCARD = r'\GPU Engine(*)\Utilization Percentage'


def _pdh_expand_paths(expand, wildcard):
    import ctypes
    from ctypes import wintypes

    size = wintypes.DWORD(0)
    try:
        status = expand(None, wildcard, None, ctypes.byref(size), 0)
    except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
        return []
    if status != 0 and (status & 0xFFFFFFFF) != _PDH_MORE_DATA:
        return []
    if not 0 < size.value <= 65536:
        return []
    buffer = ctypes.create_unicode_buffer(size.value + 1)
    length = wintypes.DWORD(len(buffer))
    try:
        status = expand(None, wildcard, ctypes.cast(buffer, ctypes.c_void_p), ctypes.byref(length), 0)
        if status != 0 or not 0 < length.value <= len(buffer):
            return []
        raw = ctypes.wstring_at(buffer, length.value)
    except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
        return []
    paths = []
    for path in raw.split('\x00'):
        if not path or path in paths:
            continue
        paths.append(path)
        if len(paths) >= 256:
            break
    return paths


def _pdh_create_state():
    import ctypes
    from ctypes import wintypes

    class PdhFmtUnion(ctypes.Union):
        _fields_ = [('longValue', ctypes.c_long), ('doubleValue', ctypes.c_double), ('largeValue', ctypes.c_int64)]

    class PdhFmtValue(ctypes.Structure):
        _anonymous_ = ('value',)
        _fields_ = [('CStatus', wintypes.DWORD), ('value', PdhFmtUnion)]

    pdh = ctypes.WinDLL('pdh', use_last_error=True)
    open_query = pdh.PdhOpenQueryW
    add_counter = pdh.PdhAddEnglishCounterW
    collect = pdh.PdhCollectQueryData
    close = pdh.PdhCloseQuery
    formatted = pdh.PdhGetFormattedCounterValue
    expand = pdh.PdhExpandWildCardPathW
    _set_api_types(open_query, [wintypes.LPCWSTR, ctypes.c_size_t, ctypes.POINTER(ctypes.c_void_p)], ctypes.c_long)
    _set_api_types(add_counter, [ctypes.c_void_p, wintypes.LPCWSTR, ctypes.c_size_t,
                                 ctypes.POINTER(ctypes.c_void_p)], ctypes.c_long)
    _set_api_types(collect, [ctypes.c_void_p], ctypes.c_long)
    _set_api_types(close, [ctypes.c_void_p], ctypes.c_long)
    _set_api_types(formatted, [ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD),
                               ctypes.POINTER(PdhFmtValue)], ctypes.c_long)
    _set_api_types(expand, [wintypes.LPCWSTR, wintypes.LPCWSTR, ctypes.c_void_p,
                            ctypes.POINTER(wintypes.DWORD), wintypes.DWORD], ctypes.c_long)
    query = ctypes.c_void_p()
    if open_query(None, 0, ctypes.byref(query)) != 0:
        return None

    def add(path):
        counter = ctypes.c_void_p()
        try:
            status = add_counter(query, path, 0, ctypes.byref(counter))
        except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
            return None
        return counter if status == 0 else None

    def add_network(wildcard):
        return [counter for counter in (add(path) for path in _pdh_expand_paths(expand, wildcard))
                if counter is not None]

    try:
        disk_read = add(_PDH_DISK_READ)
        disk_write = add(_PDH_DISK_WRITE)
        rx = add_network(_PDH_NET_RX)
        tx = add_network(_PDH_NET_TX)
        if disk_read is None and disk_write is None and not rx and not tx:
            try:
                close(query)
            except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
                pass
            return None
        return {'pdh': pdh, 'query': query, 'collect': collect, 'close': close, 'formatted': formatted,
                'value_type': PdhFmtValue, 'disk_read': disk_read, 'disk_write': disk_write,
                'rx': rx, 'tx': tx, 'primed': False}
    except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
        try:
            close(query)
        except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
            pass
        return None


def _pdh_discard_state(state):
    global _PDH_IO_STATE
    try:
        state['close'](state['query'])
    except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
        pass
    _PDH_IO_STATE = None


def _pdh_read_counter(state, counter):
    if counter is None:
        return None
    import ctypes
    from ctypes import wintypes

    value = state['value_type']()
    counter_type = wintypes.DWORD(0)
    try:
        status = state['formatted'](counter, _PDH_FMT_DOUBLE, ctypes.byref(counter_type), ctypes.byref(value))
    except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
        return None
    if status != 0 or value.CStatus not in (0, 1):
        return None
    number = value.doubleValue
    if not math.isfinite(number) or number < 0 or number >= 2**53:
        return None
    return number


def _pdh_round_rate(number):
    if number is None or not math.isfinite(number) or number < 0:
        return None
    rounded = int(round(number))
    return rounded if 0 <= rounded < 2**53 else None


def _pdh_sum_counters(state, counters):
    total = 0.0
    valid = 0
    for counter in counters:
        number = _pdh_read_counter(state, counter)
        if number is None:
            continue
        total += number
        valid += 1
    if not valid or not math.isfinite(total) or total >= 2**53:
        return None
    return _pdh_round_rate(total)


def _windows_io_rates():
    global _PDH_IO_STATE
    if sys.platform != 'win32':
        return None, None, None, None
    state = _PDH_IO_STATE
    if state is None:
        try:
            state = _pdh_create_state()
        except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
            state = None
        if state is None:
            return None, None, None, None
        _PDH_IO_STATE = state
    try:
        status = state['collect'](state['query'])
    except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
        status = -1
    if status != 0:
        _pdh_discard_state(state)
        return None, None, None, None
    if not state['primed']:
        state['primed'] = True
        return None, None, None, None
    return (_pdh_round_rate(_pdh_read_counter(state, state['disk_read'])),
            _pdh_round_rate(_pdh_read_counter(state, state['disk_write'])),
            _pdh_sum_counters(state, state['rx']), _pdh_sum_counters(state, state['tx']))


def _pdh_create_gpu_state():
    import ctypes
    from ctypes import wintypes

    class PdhFmtUnion(ctypes.Union):
        _fields_ = [('longValue', ctypes.c_long), ('doubleValue', ctypes.c_double), ('largeValue', ctypes.c_int64)]

    class PdhFmtValue(ctypes.Structure):
        _anonymous_ = ('value',)
        _fields_ = [('CStatus', wintypes.DWORD), ('value', PdhFmtUnion)]

    pdh = ctypes.WinDLL('pdh', use_last_error=True)
    open_query = pdh.PdhOpenQueryW
    add_counter = pdh.PdhAddEnglishCounterW
    collect = pdh.PdhCollectQueryData
    close = pdh.PdhCloseQuery
    formatted = pdh.PdhGetFormattedCounterValue
    expand = pdh.PdhExpandWildCardPathW
    _set_api_types(open_query, [wintypes.LPCWSTR, ctypes.c_size_t, ctypes.POINTER(ctypes.c_void_p)], ctypes.c_long)
    _set_api_types(add_counter, [ctypes.c_void_p, wintypes.LPCWSTR, ctypes.c_size_t,
                                 ctypes.POINTER(ctypes.c_void_p)], ctypes.c_long)
    _set_api_types(collect, [ctypes.c_void_p], ctypes.c_long)
    _set_api_types(close, [ctypes.c_void_p], ctypes.c_long)
    _set_api_types(formatted, [ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD),
                               ctypes.POINTER(PdhFmtValue)], ctypes.c_long)
    _set_api_types(expand, [wintypes.LPCWSTR, wintypes.LPCWSTR, ctypes.c_void_p,
                            ctypes.POINTER(wintypes.DWORD), wintypes.DWORD], ctypes.c_long)
    query = ctypes.c_void_p()
    if open_query(None, 0, ctypes.byref(query)) != 0:
        return None

    def add(path):
        counter = ctypes.c_void_p()
        try:
            status = add_counter(query, path, 0, ctypes.byref(counter))
        except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
            return None
        return counter if status == 0 else None

    try:
        counters = []
        seen = set()
        for path in _pdh_expand_paths(expand, _PDH_GPU_WILDCARD):
            if not isinstance(path, str):
                continue
            key = path.lower()
            if 'engtype_3d' not in key or key in seen:
                continue
            seen.add(key)
            counter = add(path)
            if counter is not None:
                counters.append(counter)
                if len(counters) >= 256:
                    break
        if not counters:
            try:
                close(query)
            except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
                pass
            return None
        return {'pdh': pdh, 'query': query, 'collect': collect, 'close': close, 'formatted': formatted,
                'value_type': PdhFmtValue, 'counters': counters, 'primed': False}
    except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
        try:
            close(query)
        except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
            pass
        return None


def _pdh_discard_gpu_state(state):
    global _PDH_GPU_STATE
    try:
        state['close'](state['query'])
    except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
        pass
    _PDH_GPU_STATE = None


def _pdh_max_gpu_percent(state, counters):
    best = None
    for counter in counters:
        number = _pdh_read_counter(state, counter)
        if number is None or number > 100:
            continue
        try:
            rounded = round(number, 1)
        except (OverflowError, ValueError):
            continue
        if not math.isfinite(rounded) or not 0 <= rounded <= 100:
            continue
        if best is None or rounded > best:
            best = rounded
    return best


def _windows_gpu_percent():
    global _PDH_GPU_STATE
    if sys.platform != 'win32':
        return None
    state = _PDH_GPU_STATE
    if state is None:
        try:
            state = _pdh_create_gpu_state()
        except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
            state = None
        if state is None:
            return None
        _PDH_GPU_STATE = state
    try:
        status = state['collect'](state['query'])
    except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
        status = -1
    if status != 0:
        _pdh_discard_gpu_state(state)
        return None
    if not state['primed']:
        state['primed'] = True
        return None
    return _pdh_max_gpu_percent(state, state['counters'])


def _windows_system_drive(kernel):
    import ctypes

    try:
        directory = ctypes.create_unicode_buffer(261)
        length = kernel.GetSystemWindowsDirectoryW(directory, len(directory))
        if (type(length) is not int or not 3 <= length < len(directory)
                or not isinstance(directory.value, str)
                or not re.fullmatch(r'[A-Za-z]:\\', directory.value[:3])):
            return None
        return directory.value[:2].upper()
    except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
        return None


def _windows_system_disk(kernel):
    drive = _windows_system_drive(kernel)
    if drive is None:
        return None
    root = drive + '\\'
    if kernel.GetDriveTypeW(root) != 3:  # DRIVE_FIXED only, no UNC paths or mapped drives.
        return None
    disk = shutil.disk_usage(root)
    return disk.total, disk.free


def _normalized_drive(workspace_drive):
    return workspace_drive.upper() if (isinstance(workspace_drive, str)
                                       and re.fullmatch(r'[A-Za-z]:', workspace_drive)) else None


def _windows_drive_disk(kernel, drive):
    if not isinstance(drive, str) or not re.fullmatch(r'[A-Za-z]:', drive):
        return None
    root = drive.upper() + '\\'
    if kernel.GetDriveTypeW(root) != 3:  # DRIVE_FIXED only, no UNC paths or mapped drives.
        return None
    disk = shutil.disk_usage(root)
    return disk.total, disk.free


MAX_EXTRA_VOLUMES = 6
_EXTRA_VOLUME_KEYS = frozenset(('used_percent', 'free_bytes', 'total_bytes'))


def _windows_extra_disks(kernel, excluded=()):
    """Enumerate anonymous local fixed volumes except the system and project drives."""
    skip = {drive for drive in (_normalized_drive(item) for item in excluded) if drive is not None}
    volumes = []
    try:
        for letter in 'CDEFGHIJKLMNOPQRSTUVWXYZ':
            drive = letter + ':'
            if drive in skip:
                continue
            try:
                root = drive + '\\'
                drive_type = kernel.GetDriveTypeW(root)
                if type(drive_type) is not int or drive_type != 3:  # DRIVE_FIXED only.
                    continue
                disk = shutil.disk_usage(root)
                percent, total, free = _usage_capacity((disk.total, disk.free))
                if percent is None:
                    continue
                volumes.append(dict(used_percent=percent, free_bytes=free, total_bytes=total))
                if len(volumes) >= MAX_EXTRA_VOLUMES:
                    break
            except (AttributeError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
                continue
    except Exception:
        return []
    return volumes


def _clean_extra_volumes(value):
    """Return only the three numeric fields for at most six valid volumes."""
    if not isinstance(value, list):
        return []
    volumes = []
    for item in value:
        if len(volumes) >= MAX_EXTRA_VOLUMES:
            break
        if not isinstance(item, dict) or set(item.keys()) != _EXTRA_VOLUME_KEYS:
            continue
        used = item.get('used_percent')
        free = item.get('free_bytes')
        total = item.get('total_bytes')
        if type(used) not in (int, float) or not 0 <= used <= 100:
            continue
        if (type(free) is not int or type(total) is not int
                or not 0 < total < 2**53 or not 0 <= free <= total):
            continue
        volumes.append(dict(used_percent=used, free_bytes=free, total_bytes=total))
    return volumes


def _sanitize_resources(resources):
    if isinstance(resources, dict) and 'extra_disk_volumes' in resources:
        resources = dict(resources)
        resources['extra_disk_volumes'] = _clean_extra_volumes(resources.get('extra_disk_volumes'))
    return resources


def _read_resource(read, *args):
    try:
        return read(*args)
    except (AttributeError, ImportError, OSError, OverflowError, RuntimeError, TypeError, ValueError):
        return None


def _usage_capacity(pair):
    if pair is not None:
        total, free = pair
        if type(total) is int and type(free) is int and 0 < total < 2**53 and 0 <= free <= total:
            return round(100 * (total - free) / total, 1), total, free
    return None, None, None


def _cpu_sample(kernel):
    return (time.monotonic_ns(), _read_resource(_windows_ticks, kernel),
            _read_resource(time.process_time_ns), _read_resource(os.cpu_count))


def _process_cpu_percent(before, after):
    # Process CPU time includes all its threads. Divide by the machine's logical CPU capacity once.
    elapsed = after[0] - before[0]
    cores = after[3]
    if (elapsed <= 0 or type(cores) is not int or cores <= 0 or cores != before[3]
            or before[2] is None or after[2] is None):
        return None
    used = after[2] - before[2]
    if 0 <= used <= elapsed * cores:
        return round(100 * used / (elapsed * cores), 2)
    return None


def _resources(workspace_drive=None):
    """On-demand local system snapshot and this MCP process's own counters."""
    global _RESOURCE_LAST
    result = dict(local=True, disk_scope='system', plugin_scope='mcp', quality='unavailable',
                  cpu_percent=None, memory_percent=None, memory_used_bytes=None, memory_total_bytes=None,
                  disk_percent=None, disk_free_bytes=None, disk_total_bytes=None,
                  project_disk_percent=None, project_disk_free_bytes=None, project_disk_total_bytes=None,
                  extra_disk_volumes=[],
                  plugin_cpu_percent=None, plugin_memory_bytes=None, sample_ms=None, sampled_at_ms=None,
                  uptime_seconds=None, process_count=None,
                  battery_percent=None, battery_plugged=None, battery_charging=None,
                  plugin_io_read_bytes=None, plugin_io_write_bytes=None,
                  disk_read_bytes_per_sec=None, disk_write_bytes_per_sec=None,
                  network_rx_bytes_per_sec=None, network_tx_bytes_per_sec=None,
                  gpu_percent=None)
    if sys.platform != 'win32':
        return result
    try:
        import ctypes
        kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    except (AttributeError, ImportError, OSError):
        return result

    drive = _normalized_drive(workspace_drive)
    previous = _RESOURCE_LAST
    age = time.monotonic_ns() - previous[0][0] if previous else -1
    if 0 <= age < _RESOURCE_MIN_NS and (previous[2] if len(previous) > 2 else None) == drive:
        cached = dict(previous[1])
        cached['extra_disk_volumes'] = _clean_extra_volumes(previous[1].get('extra_disk_volumes'))
        return cached
    warm = _RESOURCE_MIN_NS <= age <= _RESOURCE_MAX_NS
    before = previous[0] if warm else _cpu_sample(kernel)
    mem_pct, total, free = _usage_capacity(_read_resource(_windows_memory, kernel))
    disk_pct, capacity, available = _usage_capacity(_read_resource(_windows_system_disk, kernel))
    project_pair = _read_resource(_windows_drive_disk, kernel, drive) if drive is not None else None
    project_pct, project_capacity, project_free = _usage_capacity(project_pair)
    system_drive = _read_resource(_windows_system_drive, kernel)
    if system_drive is None:
        candidate = os.environ.get('SystemDrive', '')
        if isinstance(candidate, str) and re.fullmatch(r'[A-Za-z]:', candidate):
            system_drive = candidate.upper()
    extra_volumes = _clean_extra_volumes(
        _read_resource(_windows_extra_disks, kernel, (system_drive, drive)))
    working_set = _read_resource(_windows_working_set, kernel)
    uptime = _read_resource(_windows_uptime, kernel)
    process_count = _read_resource(_windows_process_count, kernel)
    battery = _read_resource(_windows_battery, kernel)
    io_pair = _read_resource(_windows_process_io, kernel)
    io_rates = _read_resource(_windows_io_rates)
    gpu = _read_resource(_windows_gpu_percent)
    if type(uptime) is not int or not 0 <= uptime < 2**53:
        uptime = None
    if type(process_count) is not int or not 0 <= process_count < 2**53:
        process_count = None
    battery_percent = battery_plugged = battery_charging = None
    if isinstance(battery, tuple) and len(battery) == 3:
        percent, plugged, charging = battery
        if type(percent) is int and 0 <= percent <= 100:
            battery_percent = percent
            battery_plugged = plugged if type(plugged) is int and plugged in (0, 1) else None
            battery_charging = charging if type(charging) is int and charging in (0, 1) else None
    io_read = io_write = None
    if isinstance(io_pair, tuple) and len(io_pair) == 2:
        io_read, io_write = io_pair
        io_read = io_read if type(io_read) is int and 0 <= io_read < 2**53 else None
        io_write = io_write if type(io_write) is int and 0 <= io_write < 2**53 else None
    if isinstance(io_rates, dict):
        io_rates = tuple(io_rates.get(name) for name in (
            'disk_read_bytes_per_sec', 'disk_write_bytes_per_sec',
            'network_rx_bytes_per_sec', 'network_tx_bytes_per_sec'))
    if isinstance(io_rates, (tuple, list)) and len(io_rates) == 4:
        disk_read_bps, disk_write_bps, network_rx_bps, network_tx_bps = (
            value if type(value) is int and 0 <= value < 2**53 else None for value in io_rates)
    else:
        disk_read_bps = disk_write_bps = network_rx_bps = network_tx_bps = None
    if type(gpu) is int:
        gpu_percent = gpu if 0 <= gpu <= 100 else None
    elif type(gpu) is float and math.isfinite(gpu) and 0 <= gpu <= 100:
        gpu_percent = gpu
    else:
        gpu_percent = None
    if not warm:
        remaining = _RESOURCE_MIN_NS - (time.monotonic_ns() - before[0])
        if remaining > 0:
            time.sleep(remaining / 1_000_000_000)
    after = _cpu_sample(kernel)
    elapsed = after[0] - before[0]
    cpu = plugin_cpu = None
    if _RESOURCE_MIN_NS <= elapsed <= _RESOURCE_MAX_NS:
        cpu = _cpu_percent(before[1], after[1])
        plugin_cpu = _process_cpu_percent(before, after)
    if cpu is not None or plugin_cpu is not None:
        result['sample_ms'] = round(elapsed / 1_000_000)
    if type(working_set) is not int or not 0 <= working_set < 2**53:
        working_set = None
    result.update(cpu_percent=cpu, memory_percent=mem_pct, memory_total_bytes=total,
                  memory_used_bytes=total - free if total is not None else None,
                  disk_percent=disk_pct, disk_total_bytes=capacity, disk_free_bytes=available,
                  project_disk_percent=project_pct, project_disk_total_bytes=project_capacity,
                  project_disk_free_bytes=project_free,
                  extra_disk_volumes=extra_volumes,
                  plugin_cpu_percent=plugin_cpu, plugin_memory_bytes=working_set,
                  uptime_seconds=uptime, process_count=process_count,
                  battery_percent=battery_percent, battery_plugged=battery_plugged, battery_charging=battery_charging,
                  plugin_io_read_bytes=io_read, plugin_io_write_bytes=io_write,
                  disk_read_bytes_per_sec=disk_read_bps, disk_write_bytes_per_sec=disk_write_bps,
                  network_rx_bytes_per_sec=network_rx_bps, network_tx_bytes_per_sec=network_tx_bps,
                  gpu_percent=gpu_percent)
    values = (cpu, mem_pct, disk_pct, plugin_cpu, working_set)
    extra_values = (uptime, process_count, battery_percent, battery_plugged, battery_charging, io_read, io_write,
                    disk_read_bps, disk_write_bps, network_rx_bps, network_tx_bps, gpu_percent)
    if any(value is not None for value in values) or any(value is not None for value in extra_values) or extra_volumes:
        result.update(quality='measured' if None not in values else 'partial', sampled_at_ms=_now_ms())
    _RESOURCE_LAST = after, {**result, 'extra_disk_volumes': [dict(item) for item in extra_volumes]}, drive
    return result


def usage_summary(scope, session_id, **options):
    workspace_drive = options.pop('workspace_drive', None)
    result = {"version": 1, "scope": scope, "session_id": session_id, "ok": False}
    try:
        if scope == "quota":
            data, observed = _quota(session_id)
        elif scope == "git":
            data, observed = _git(session_id), _now_ms()
        elif scope == 'resources':
            resources = _sanitize_resources(_resources(workspace_drive))
            data = {'resources': resources}
            observed = resources.get('sampled_at_ms') or _now_ms()
        else:
            from minimax_usage import error_code, query_summary
            try:
                data = query_summary(scope, session_id, **options)
            except Exception as error:
                raise Unavailable(error_code(error)) from None
            if scope == "dashboard":
                data["resources"] = _sanitize_resources(_resources(workspace_drive))
            observed = _now_ms()
            if scope != "speed":
                result["git_available"] = _bound_root(session_id) is not None
        return {**result, "ok": True, "observed_at_ms": observed, "data": data}
    except Unavailable as error:
        reason = str(error)
    except Exception:
        reason = "query_unavailable"
    return {**result, "observed_at_ms": _now_ms(), "error": reason}


def _error(identifier, code, message):
    return {"jsonrpc": "2.0", "id": identifier, "error": {"code": code, "message": message}}


def _json(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def _valid_tool_groups(groups):
    if not isinstance(groups, list) or len(groups) > 5:
        return False
    numeric = {'calls', 'errors', 'denied', 'timed', 'milliseconds'}
    for group in groups:
        if not isinstance(group, dict) or group.keys() != numeric | {'name'}:
            return False
        name = group['name']
        if not isinstance(name, str) or (name != '…' and not re.fullmatch(r'[A-Za-z0-9_.:-]{1,80}', name)):
            return False
        if any(type(group[field]) is not int or not 0 <= group[field] < 2**53 for field in numeric):
            return False
        if group['errors'] + group['denied'] > group['calls'] or group['timed'] > group['calls']:
            return False
    return True


def _valid_breakdown(parts):
    kinds = {'system', 'rules', 'memory', 'skills', 'tools', 'tool_output', 'history', 'user',
             'assistant', 'thinking', 'files', 'attachment', 'other'}
    if not isinstance(parts, list) or len(parts) > len(kinds):
        return False
    total = 0
    for part in parts:
        if not isinstance(part, dict) or part.keys() != {'kind', 'tokens'}:
            return False
        kind, tokens = part['kind'], part['tokens']
        if not isinstance(kind, str) or kind not in kinds or type(tokens) is not int or tokens < 0:
            return False
        kinds.remove(kind)
        total += tokens
    return total < 2**53


def _valid_tool_summary(item):
    # The five visible groups can be a strict subset of the measured session.
    fields = {'results', 'timed', 'milliseconds', 'group_count', 'order'}
    if not item.keys() & fields:
        return True
    if not fields | {'total', 'errors', 'denied', 'groups'} <= item.keys():
        return False
    groups = item['groups']
    if any(item[key] is None for key in ('results', 'timed', 'milliseconds', 'group_count', 'total', 'errors', 'denied')):
        return False
    size, matched = item['group_count'], item['results']
    if not (size <= min(32, matched) and len(groups) == min(5, size) and matched <= item['total']
            and item['timed'] <= matched and item['errors'] + item['denied'] <= matched):
        return False
    if (not item['timed'] and item['milliseconds']) or len({row['name'] for row in groups}) != len(groups):
        return False
    if any(not row['calls'] or (not row['timed'] and row['milliseconds']) for row in groups):
        return False
    rest = {field: item[field] - sum(row['calls' if field == 'results' else field] for row in groups)
            for field in ('results', 'timed', 'milliseconds', 'errors', 'denied')}
    if size == len(groups):
        return not any(rest.values())
    return (min(rest.values()) >= 0 and rest['results'] >= size - len(groups)
            and rest['timed'] <= rest['results'] and rest['errors'] + rest['denied'] <= rest['results']
            and (rest['timed'] > 0 or rest['milliseconds'] == 0))


def _valid_metrics(metrics):
    if not isinstance(metrics, dict) or not metrics or not metrics.keys() <= NATIVE_METRICS.keys():
        return False
    for key, item in metrics.items():
        if not isinstance(item, dict) or not item or not item.keys() <= set(NATIVE_METRICS[key]):
            return False
        for field, value in item.items():
            if field == 'breakdown':
                if not _valid_breakdown(value):
                    return False
                continue
            if field == 'show_tips':
                if type(value) is not bool:
                    return False
                continue
            if field == 'order':
                if value not in ('calls', 'duration', 'errors'):
                    return False
                continue
            if field == 'groups':
                if not _valid_tool_groups(value):
                    return False
                continue
            if value is None:
                continue
            if field in ('model', 'last_model'):
                if not isinstance(value, str) or not 0 < len(value) <= 128 or not value.isprintable():
                    return False
            elif field == 'status':
                if value not in ('running', 'completed', 'aborted', 'error'):
                    return False
            elif field == 'percent':
                if type(value) not in (int, float) or not 0 <= value < 2**53:
                    return False
            elif type(value) is not int or not 0 <= value < 2**53:
                return False
        if key == 'tools' and not _valid_tool_summary(item):
            return False
    return True


def _with_hover(hover, scope, session_id, args):
    hover_models = {} if hover is not None and scope == 'dashboard' else None
    # Speed-only permission covers the active session. The cross-session cache belongs to dashboard.
    hover_speed = {} if hover_models is not None else None
    if scope == 'hover':
        summary = dict(version=1, scope=scope, session_id=session_id, ok=True, observed_at_ms=_now_ms(), data={})
    else:
        options = {key: args[key] for key in INSIGHT_ARGS if key in args} if scope == 'insights' else {}
        if scope in ('resources', 'dashboard') and 'workspace_drive' in args:
            options['workspace_drive'] = args['workspace_drive']
        # Only the local renderer receives these projections. No new client option or MCP payload.
        if hover_models is not None:
            options['hover_models'] = hover_models
        if hover_speed is not None:
            options['hover_speed'] = hover_speed
        summary = usage_summary(scope, session_id, **options)
    if hover is None or not summary['ok']:
        return summary
    data = dict(summary['data'])
    try:
        if scope in ('speed', 'dashboard'):
            settings = {key: args[key] for key in DASHBOARD_DISPLAY if key in args} if scope == 'dashboard' else {}
            speed = {**data, **settings}
            if hover_speed:
                speed['_hover_speed'] = hover_speed
                # Publish only two numeric fields, never the private cross-session history.
                session_view = hover_speed.get('scopes', {}).get('session', {}).get('all', {})
                if not session_view.get('partial') and session_view.get('samples') and session_view.get('average_tps'):
                    data['session_mean_tps'] = session_view['average_tps']
                    data['session_speed_samples'] = session_view['samples']
            marker = hover.publish(session_id, speed)
            if marker:
                data['hover_id'] = marker
        if scope in ('hover', 'dashboard', 'git', 'quota', 'resources'):
            payload = args.get('metrics', dict(data))
            if scope == 'dashboard' and 'show_cost' in args:
                payload = {**data, **{field: args[field] for field in DASHBOARD_DISPLAY if field in args}}
            if hover_models:
                payload = dict(payload, _hover_models=hover_models)
            marker = hover.publish_metrics(session_id, scope, payload, summary['observed_at_ms'])
            if marker:
                data['hover_id' if scope == 'hover' else 'metric_hover_id'] = marker
    except Exception:
        pass
    return {**summary, 'data': data}


def _tool_call(name, args, hover):
    if not isinstance(args, dict) or name not in (TOOL['name'], HISTORY_TOOL['name']):
        raise ValueError('invalid tool')
    legacy = name == HISTORY_TOOL['name']
    scope = args.get('scope', 'current' if legacy else None)
    session_id = args.get('session_id')
    if 'session_id' in args or not legacy or scope in ('insights', 'current', 'now', 'session'):
        if (not isinstance(session_id, str) or not 1 <= len(session_id) <= 256
                or session_id.strip() != session_id or not session_id.isprintable()):
            raise ValueError('invalid session')
    keys = {'scope', 'session_id'}
    if legacy:
        keys.add('host')
        if args.get('host', 'minimax') not in ('minimax', 'mcode'):
            raise ValueError('invalid host')
    elif scope not in SCOPES:
        raise ValueError('invalid scope')
    if not legacy and scope in ('resources', 'dashboard'):
        keys.add('workspace_drive')
        if 'workspace_drive' in args and (not isinstance(args['workspace_drive'], str)
                or not re.fullmatch(r'[A-Za-z]:', args['workspace_drive'])):
            raise ValueError('invalid workspace drive')
    if scope == 'insights':
        from minimax_usage import validate_insights, validate_ranking
        keys.update(INSIGHT_ARGS)
        if 'after' in args and not isinstance(args['after'], list):
            raise ValueError('invalid cursor')
        if any(key in args and not isinstance(args[key], str) for key in ('start_date', 'end_date')):
            raise ValueError('invalid date')
        if 'project_id' in args and not isinstance(args['project_id'], str):
            raise ValueError('invalid project')
        if any(key in args and not isinstance(args[key], str) for key in ('session_exact', 'agent_exact', 'turn_exact')):
            raise ValueError('invalid exact ID')
        if 'main_only' in args and args['main_only'] is not True:
            raise ValueError('invalid main-only filter')
        if 'models' in args and not isinstance(args['models'], list):
            raise ValueError('invalid models')
        options = {key: args[key] for key in INSIGHT_ARGS if key in args}
        if 'group' in args:
            if (type(args.get('limit', 50)) is not int or args.get('limit', 50) > 50
                    or ('snapshot' in args and not isinstance(args['snapshot'], dict))):
                raise ValueError('invalid ranking')
            validate_ranking(**options)
        elif any(key in args for key in ('sort', 'direction', 'offset', 'snapshot')):
            raise ValueError('missing group')
        else:
            validate_insights(**options)
    elif scope == 'dashboard' and not legacy:
        keys.update(DASHBOARD_DISPLAY)
        rate = args.get('exchange_rate')
        if (type(args.get('show_cost', True)) is not bool or args.get('currency', 'USD') not in ('USD', 'CNY')
                or (rate is not None and (type(rate) not in (int, float) or not 0 < rate <= 1000000))):
            raise ValueError('invalid dashboard display settings')
    elif scope == 'hover' and not legacy:
        keys.add('metrics')
        if not _valid_metrics(args.get('metrics')):
            raise ValueError('invalid metrics')
    if not args.keys() <= keys:
        raise ValueError('invalid arguments')
    if not legacy or scope == 'insights':
        return _with_hover(hover, scope, session_id, args)
    from minimax_usage import error_code, history, open_reader, parse_history
    parse_history(scope, session_id)
    result = {'scope': scope, 'session_id': session_id, 'version': 1, 'observed_at_ms': _now_ms()}
    try:
        with closing(open_reader()) as con:
            data = history(con, scope, session_id)
        return {**result, 'ok': True, 'data': data}
    except ValueError:
        raise
    except Exception as error:
        return {**result, 'ok': False, 'error': error_code(error)}


def dispatch(request, hover=None):
    if not isinstance(request, dict) or request.get("jsonrpc") != "2.0" or not isinstance(request.get("method"), str):
        return _error(None, -32600, "Invalid request")
    if "id" not in request:
        return None
    identifier = request["id"]
    if identifier is not None and type(identifier) not in (int, str):
        return _error(None, -32600, "Invalid request ID")
    params = request.get("params", {})
    method = request["method"]
    if not isinstance(params, dict):
        return _error(identifier, -32602, "Invalid params")
    if method == "initialize":
        requested = params.get("protocolVersion")
        versions = ("2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25")
        result = {"protocolVersion": requested if requested in versions else versions[-1],
                  "capabilities": {"tools": {}}, "serverInfo": {"name": "minimax-usage", "version": "1.0.0"}}
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = {"tools": [TOOL, HISTORY_TOOL]}
    elif method == "tools/call":
        try:
            summary = _tool_call(params.get('name'), params.get('arguments'), hover)
        except ValueError:
            return _error(identifier, -32602, "Invalid tool or arguments")
        result = {"content": [{"type": "text", "text": _json(summary)}], "isError": not summary["ok"]}
    else:
        return _error(identifier, -32601, "Method not found")
    return {"jsonrpc": "2.0", "id": identifier, "result": result}


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace", newline="\n")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    hover = None
    if sys.platform == 'win32' and not sys.stdin.isatty():
        try:
            from minimax_hover import installed_hover
            hover = installed_hover(Path(__file__))
        except Exception:
            pass
    try:
        _serve(hover)
    finally:
        if hover is not None:
            hover.close()


def _serve(hover):
    initialized = False
    for line in sys.stdin.buffer:
        try:
            request = json.loads(line.decode("utf-8"))
        except (ValueError, RecursionError):
            print(_json(_error(None, -32700, "Parse error")), flush=True)
            continue
        try:
            response = dispatch(request, hover if initialized else None)
            if response and 'result' in response and request.get('method') == 'initialize':
                initialized = True
            if response is not None:
                print(_json(response), flush=True)
        except (ValueError, TypeError, RecursionError):
            print(_json(_error(None, -32603, "Internal error")), flush=True)


if __name__ == "__main__":
    main()
