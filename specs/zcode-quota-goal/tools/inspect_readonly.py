#!/usr/bin/env python3
"""Optional read-only metadata probe; Python 3.8+. No network, secrets, DB rows or extraction."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import struct
import sys

MAX_HEADER = 64 * 1024 * 1024
KEYWORDS = [b'/api/monitor/usage/quota/limit', b'tool-usage',
            b'credit-usage/usage-detail', b'/api/v1/mcp/usage', b'TIME_LIMIT',
            b'MCP_USAGE_LIMIT', b'total_usage', b'next_refresh_at', b'server_time',
            b'chat-context-usage-trigger', b'CodingPlanUsageRemainingPanel',
            b'tool_usage', b'zcodeMcpQuotaProvider', b'getCodingPlanUsageSnapshot']
NAME_HINT = re.compile(r'usage|quota|mcp|renderer|preload|main|service|index', re.I)
TABLES = ('tool_usage', 'session', 'turn_usage', 'model_usage')

def sha256(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for b in iter(lambda: f.read(1024*1024), b''):
            h.update(b)
    return h.hexdigest()

def inventory_asar(path, scan=False, max_scan_mib=128):
    if not path.is_file():
        raise ValueError('asar_not_found')
    size = path.stat().st_size
    if size < 16:
        raise ValueError('asar_too_short')
    with path.open('rb') as f:
        marker, header_size = struct.unpack('<II', f.read(8))
        if marker != 4 or not (8 <= header_size <= MAX_HEADER) or header_size + 8 > size:
            raise ValueError('unsupported_asar_header')
        header = f.read(header_size)
        payload_size, string_size = struct.unpack('<II', header[:8])
        if payload_size + 4 > header_size or string_size > payload_size - 4 or 8 + string_size > len(header):
            raise ValueError('invalid_asar_header_length')
        tree = json.loads(header[8:8+string_size].decode('utf-8'))
        if not isinstance(tree, dict) or not isinstance(tree.get('files'), dict):
            raise ValueError('invalid_asar_index')
        base = 8 + header_size
        stack = [('', tree['files'])]
        candidates = []
        packed = []
        entries = 0
        while stack:
            prefix, files = stack.pop()
            for name, meta in files.items():
                if not isinstance(name, str) or not isinstance(meta, dict):
                    continue
                # No path extraction; skip unusual names and symlinks.
                if name in ('.', '..') or '/' in name or '\\' in name or '\x00' in name:
                    continue
                rel = prefix + name
                if len(rel) > 1000:
                    continue
                entries += 1
                if entries > 500000:
                    raise ValueError('asar_index_entry_limit')
                if 'link' in meta:
                    continue
                if isinstance(meta.get('files'), dict):
                    stack.append((rel + '/', meta['files']))
                    continue
                ext = Path(rel).suffix.lower()
                if ext not in ('.js','.cjs','.mjs','.json','.map'):
                    continue
                n = meta.get('size')
                if not isinstance(n, int) or n < 0:
                    continue
                if NAME_HINT.search(name) and len(candidates) < 150:
                    candidates.append({'entry': rel, 'size': n, 'unpacked': bool(meta.get('unpacked'))})
                if meta.get('unpacked') or ext == '.map':
                    continue
                try:
                    off = int(meta['offset'])
                except (KeyError, ValueError, TypeError):
                    continue
                if off < 0 or base + off + n > size:
                    continue
                packed.append((rel, base + off, n, bool(NAME_HINT.search(name))))
        hits = []
        scanned = 0
        scanned_files = 0
        budget = max_scan_mib * 1024 * 1024
        if scan:
            for rel, off, n, hint in sorted(packed, key=lambda p: (not p[3], p[0])):
                if scanned >= budget or len(hits) >= 250:
                    break
                take = min(n, budget - scanned)
                f.seek(off)
                read = 0
                tail = b''
                found = set()
                while read < take:
                    block = f.read(min(1024*1024, take-read))
                    if not block:
                        break
                    chunk = tail + block
                    for term in KEYWORDS:
                        if term in found:
                            continue
                        loc = chunk.find(term)
                        if loc >= 0 and len(hits) < 250:
                            hits.append({'entry': rel, 'keyword': term.decode('ascii'),
                                         'entry_offset': read-len(tail)+loc})
                            found.add(term)
                    read += len(block)
                    tail = chunk[-128:]
                scanned += read
                scanned_files += 1
    return {'size_bytes':size, 'sha256':sha256(path), 'indexed_entries':entries,
            'candidate_entries':candidates, 'keyword_hits':hits, 'scan_enabled':scan,
            'scan_bytes':scanned, 'scanned_files':scanned_files,
            'scan_complete':bool(scan and scanned_files == len(packed) and scanned == sum(p[2] for p in packed)),
            'note':'Keyword presence is not a runtime path; scan is bounded and excludes unpacked/source maps.'}

def inspect_db(path):
    if not path.is_file():
        raise ValueError('database_not_found')
    # as_uri handles reserved characters and Windows paths; read-only URI prevents file creation.
    uri = path.resolve().as_uri() + '?mode=ro'
    with sqlite3.connect(uri, uri=True, timeout=2) as con:
        con.execute('PRAGMA query_only=ON')
        version = con.execute('PRAGMA user_version').fetchone()[0]
        result = {}
        for table in TABLES:
            exists = con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()
            if not exists:
                result[table] = {'present':False}
                continue
            # SQL identifiers from constant allowlist only. Do not return defaults or actual row values.
            cols = con.execute('PRAGMA table_info("'+table+'")').fetchall()
            idx = con.execute('PRAGMA index_list("'+table+'")').fetchall()
            result[table] = {'present':True, 'columns':[{'name':r[1], 'type':r[2], 'notnull':bool(r[3]), 'pk_order':r[5]} for r in cols],
                             'indexes':[{'name':r[1], 'unique':bool(r[2])} for r in idx]}
    return {'user_version':version, 'tables':result, 'note':'Schema only; no rows queried. Read-only connection, normal WAL visibility.'}

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--asar', type=Path, help='Explicit path to actual installed app.asar')
    p.add_argument('--db', type=Path, help='Explicit path to resolved SQLite DB')
    p.add_argument('--scan', action='store_true', help='Scan bounded packed JS/JSON bytes for fixed keywords; print no contents')
    p.add_argument('--max-scan-mib', type=int, default=128)
    a = p.parse_args()
    if not a.asar and not a.db:
        p.error('provide --asar and/or --db')
    if not 1 <= a.max_scan_mib <= 512:
        p.error('--max-scan-mib must be 1..512')
    result = {'probe_version':1, 'read_only':True}
    failed = False
    for name, fn in [('asar', lambda: inventory_asar(a.asar, a.scan, a.max_scan_mib)), ('db', lambda: inspect_db(a.db))]:
        if getattr(a, name) is None:
            continue
        try:
            result[name] = fn()
        except (OSError, ValueError, sqlite3.Error, struct.error, RecursionError) as e:
            # Avoid returning paths or raw errors; code is sufficient for initial triage.
            result[name] = {'status':'unavailable', 'error_type':type(e).__name__,
                            'reason':str(e) if isinstance(e, ValueError) and re.fullmatch(r'[a-z_]{1,64}', str(e)) else 'inspect_failed'}
            failed = True
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return int(failed)

if __name__ == '__main__':
    sys.exit(main())
