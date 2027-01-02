#!/usr/bin/env python3
"""Loopback-only fake OpenAI-compatible endpoint for the ISOLATED ZCode instance.

Binds 127.0.0.1:9406 only. Serves /v1/models and /v1/chat/completions (streaming SSE and JSON)
with canned synthetic text; no network access, no state, no logging of request bodies.

Usage: python3 -B fake_openai.py [--port 9406]
"""
import argparse
import json
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MODEL = "synthetic-model"
REPLY = "Synthetic reply from the loopback fake endpoint. No real model was called."


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):  # keep the console quiet; never log bodies
        pass

    def _send(self, code, body, ctype="application/json"):
        data = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path.rstrip("/") in ("/v1/models", "/models"):
            self._send(200, json.dumps({"object": "list", "data": [
                {"id": MODEL, "object": "model", "created": 0, "owned_by": "synthetic"}]}))
        else:
            self._send(404, json.dumps({"error": {"message": "not found"}}))

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b""
        if self.path.rstrip("/") not in ("/v1/chat/completions", "/chat/completions"):
            return self._send(404, json.dumps({"error": {"message": "not found"}}))
        try:
            req = json.loads(raw.decode("utf-8") or "{}")
        except ValueError:
            req = {}
        model = req.get("model") or MODEL
        created = int(time.time())
        cid = "chatcmpl-synthetic"
        usage = {"prompt_tokens": 12, "completion_tokens": 9, "total_tokens": 21}
        # "SLOW" anywhere in the conversation makes the streamed reply take ~40s: lets a task stay in
        # the running state while menu/identity probes are executed against its row.
        slow = "SLOW" in json.dumps(req.get("messages") or [])
        text = (REPLY + " SLOW-MODE " * 12) if slow else REPLY
        if not req.get("stream"):
            return self._send(200, json.dumps({
                "id": cid, "object": "chat.completion", "created": created, "model": model,
                "choices": [{"index": 0, "message": {"role": "assistant", "content": REPLY}, "finish_reason": "stop"}],
                "usage": usage}))
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        words = text.split(" ")
        gap = 0.9 if slow else 0.03
        try:
            first = {"id": cid, "object": "chat.completion.chunk", "created": created, "model": model,
                     "choices": [{"index": 0, "delta": {"role": "assistant", "content": ""}, "finish_reason": None}]}
            self.wfile.write(("data: %s\n\n" % json.dumps(first)).encode("utf-8"))
            self.wfile.flush()
            for i, w in enumerate(words):
                chunk = {"id": cid, "object": "chat.completion.chunk", "created": created, "model": model,
                         "choices": [{"index": 0, "delta": {"content": ("" if i == 0 else " ") + w}, "finish_reason": None}]}
                self.wfile.write(("data: %s\n\n" % json.dumps(chunk)).encode("utf-8"))
                self.wfile.flush()
                time.sleep(gap)
            last = {"id": cid, "object": "chat.completion.chunk", "created": created, "model": model,
                    "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}], "usage": usage}
            self.wfile.write(("data: %s\n\ndata: [DONE]\n\n" % json.dumps(last)).encode("utf-8"))
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=9406)
    a = ap.parse_args()
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    print("fake openai endpoint on 127.0.0.1:%d" % a.port, flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
