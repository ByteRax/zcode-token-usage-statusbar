#!/usr/bin/env python3
"""Loopback-only HTTPS release origin for the isolated theme-r2 instance.

Serves GET https://127.0.0.1:<port>/stable.json and /objects/<assetName> from --dir
(the release dir produced by `tr2iso.sh release <seq>`). Binds 127.0.0.1 only, TLS with
the make_tls.py chain. Every request is appended to --log as one JSON line
{ts, method, path, status, bytes} — request bodies are never read or logged.

Usage: python3 -B serve_origin.py --dir RELEASE_DIR --port 8471 --tls TLS_DIR [--log PATH]
Side effects: listens on 127.0.0.1:<port>; appends to the log file.
"""
import argparse
import json
import os
import ssl
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        root = self.server.release_dir
        path = self.path.split("?", 1)[0]
        rel = path.lstrip("/")
        if not rel or "/" in os.path.dirname(rel) or ".." in rel:
            return self._send(404, b'{"error":"not found"}')
        fp = os.path.join(root, rel)
        if not os.path.isfile(fp):
            return self._send(404, b'{"error":"not found"}')
        with open(fp, "rb") as f:
            data = f.read()
        self._send(200, data, ctype="application/json")
        self._log(path, 200, len(data))

    def _send(self, code, body, ctype="application/json"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)
        if code != 200:
            self._log(self.path, code, 0)

    def _log(self, path, status, nbytes):
        entry = {"ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                 "method": "GET", "path": path, "status": status, "bytes": nbytes}
        try:
            with open(self.server.log_path, "a", encoding="utf-8") as f:
                f.write(json.dumps(entry, ensure_ascii=False) + "\n")
        except Exception:
            pass


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, addr, handler, release_dir, log_path):
        super().__init__(addr, handler)
        self.release_dir = release_dir
        self.log_path = log_path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", required=True)
    ap.add_argument("--port", type=int, required=True)
    ap.add_argument("--tls", required=True)
    ap.add_argument("--log", default=None)
    a = ap.parse_args()
    if not os.path.isfile(os.path.join(a.dir, "stable.json")):
        sys.exit("serve_origin: no stable.json under %s" % a.dir)
    log_path = a.log or os.path.join(os.path.dirname(os.path.abspath(a.tls)), "origin-requests.jsonl")
    srv = Server(("127.0.0.1", a.port), Handler, os.path.abspath(a.dir), log_path)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(os.path.join(a.tls, "server.pem"), os.path.join(a.tls, "server.key"))
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    print("origin serving %s on https://127.0.0.1:%d (log %s)" % (a.dir, a.port, log_path), flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
