#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""fastfetch_fixture_shots.py —— Fastfetch 硬件传感器增强 UI 夹具截图与几何验收（QA 用，非分发清单成员）。

在独立无头 Chrome（自动分配空闲调试端口，绝不连接现用 ZCode 的 9229）中加载 QA 复刻页
（tests/speed-tooltip-host/host.html + 本工作树 overlay.js），按规格 §6/§10 注入桩回包、
window.__zusageFastfetch 推送与 window.__zusageSysmon V2 帧，覆盖：
  8 状态（absent / downloading / ready-available / gpu-only / no-sensor / checksum-mismatch /
          old-loader / external-found）× 深色/浅色 × 320px/480px/宽屏
并对每个状态采集卡片及按钮栏几何溢出断言（scrollWidth <= clientWidth）。
零第三方依赖（仅 Python 3.8+ 标准库 + 本机 Chrome）。

用法：
  python3 -B scripts/fastfetch_fixture_shots.py [--out dist/fastfetch-fixture-screens]
"""
import argparse
import base64
import hashlib
import json
import os
import pathlib
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
# 默认输出落在仓库 dist/（不入库），不再依赖某台 macOS 机器的用户目录
DEFAULT_OUT = ROOT / "dist" / "fastfetch-fixture-screens"


def _chrome_candidates():
    cands = [
        # macOS
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        shutil.which("google-chrome") or "",
        shutil.which("chromium") or "",
        shutil.which("chrome") or "",
        shutil.which("msedge") or "",
    ]
    # Windows（Edge 同为 Chromium 内核，作兜底）；env 缺失时不追加相对路径
    for env_key, sub in (
        ("ProgramFiles", r"Google\Chrome\Application\chrome.exe"),
        ("ProgramFiles(x86)", r"Google\Chrome\Application\chrome.exe"),
        ("LOCALAPPDATA", r"Google\Chrome\Application\chrome.exe"),
        ("ProgramFiles", r"Microsoft\Edge\Application\msedge.exe"),
        ("ProgramFiles(x86)", r"Microsoft\Edge\Application\msedge.exe"),
    ):
        base = os.environ.get(env_key)
        if base:
            cands.append(os.path.join(base, sub))
    return cands


CHROME_CANDIDATES = _chrome_candidates()

HEADER_HTML = """<header data-testid="workspace-header" style="height:48px;box-sizing:border-box;padding:8px;-webkit-app-region:drag;flex:none;border-bottom:1px solid var(--color-border,rgba(255,255,255,.08))">
  <div style="display:flex;align-items:center;gap:8px;height:32px;padding-left:232px">
    <div style="flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:6px">
      <button type="button" data-testid="workspace-path" style="display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 8px;border:0;border-radius:6px;background:transparent;color:var(--color-foreground-subtle,#9ca3af);font-size:14px;max-width:260px;overflow:hidden;white-space:nowrap">Fastfetch UI Fixture</button>
    </div>
    <div style="flex:none;display:flex;align-items:center;gap:8px">
      <button type="button" data-testid="workspace-share" aria-label="share" style="width:28px;height:28px;border:0;border-radius:6px;background:var(--color-surface-3,rgba(255,255,255,.1))"></button>
      <button type="button" data-testid="workspace-more" aria-label="more" style="width:28px;height:28px;border:0;border-radius:6px;background:var(--color-surface-3,rgba(255,255,255,.1))"></button>
    </div>
  </div>
</header>
<script>
try {
  localStorage.setItem('zusage3.show', JSON.stringify({win:1,turn:1,today:1,sub:1,tools:1,git:1,proj:1,subRate:1,wfChip:1,sysmon:1}));
  localStorage.setItem('zusage3.sec', 'resmon');
  localStorage.setItem('zusage3.resTab', 'resources');
  localStorage.setItem('zusage3.lang', 'zh');
} catch (e) {}
</script>"""


def find_chrome():
    for c in CHROME_CANDIDATES:
        if c and os.path.isfile(c) and os.access(c, os.X_OK):
            return c
    raise RuntimeError("未找到本机 Chrome / Chromium 可执行文件")


def pick_free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
        if port == 9229:
            return pick_free_port()
        return port


class MiniCDP:
    """最小纯标准库 RFC 6455 CDP WebSocket 客户端（仅用于本地 127.0.0.1 夹具端口）。"""

    def __init__(self, ws_url):
        m = re.match(r"^ws://([^:/]+):(\d+)(/.*)$", ws_url)
        if not m:
            raise ValueError("无效 ws url: " + ws_url)
        host, port, path = m.group(1), int(m.group(2)), m.group(3)
        self.sock = socket.create_connection((host, port), timeout=15)
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}:{port}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n"
        ).encode("ascii")
        self.sock.sendall(req)
        buf = b""
        while b"\r\n\r\n" not in buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise RuntimeError("CDP WebSocket 握手提前断开")
            buf += chunk
        head, self.extra = buf.split(b"\r\n\r\n", 1)
        if b" 101 " not in head.split(b"\r\n", 1)[0]:
            raise RuntimeError("CDP WebSocket 握手失败: " + head.decode("utf-8", "replace"))
        self.msg_id = 0

    def _recv_exact(self, n):
        while len(self.extra) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise RuntimeError("CDP 连接关闭")
            self.extra += chunk
        out, self.extra = self.extra[:n], self.extra[n:]
        return out

    def _send_text(self, text):
        data = text.encode("utf-8")
        mask = os.urandom(4)
        n = len(data)
        header = bytearray([0x81])
        if n < 126:
            header.append(0x80 | n)
        elif n < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", n))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", n))
        header.extend(mask)
        masked = bytes(b ^ mask[i & 3] for i, b in enumerate(data))
        self.sock.sendall(bytes(header) + masked)

    def _recv_frame(self):
        b1, b2 = self._recv_exact(2)
        opcode = b1 & 0x0F
        masked = (b2 & 0x80) != 0
        length = b2 & 0x7F
        if length == 126:
            length = struct.unpack("!H", self._recv_exact(2))[0]
        elif length == 127:
            length = struct.unpack("!Q", self._recv_exact(8))[0]
        mask = self._recv_exact(4) if masked else b""
        payload = self._recv_exact(length)
        if masked:
            payload = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
        return opcode, payload

    def call(self, method, params=None):
        self.msg_id += 1
        cid = self.msg_id
        self._send_text(json.dumps({"id": cid, "method": method, "params": params or {}}))
        while True:
            op, payload = self._recv_frame()
            if op == 8:
                raise RuntimeError("CDP 对端关闭")
            if op == 9:  # ping -> pong
                continue
            if op != 1:
                continue
            msg = json.loads(payload.decode("utf-8"))
            if msg.get("id") == cid:
                if "error" in msg:
                    raise RuntimeError(f"CDP {method} 失败: {msg['error']}")
                return msg.get("result", {})

    def eval_js(self, expr):
        r = self.call("Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": True})
        if "exceptionDetails" in r:
            raise RuntimeError("JS 异常: " + json.dumps(r["exceptionDetails"], ensure_ascii=False)[:300])
        return r.get("result", {}).get("value")

    def close(self):
        try:
            self.sock.close()
        except Exception:
            pass


def build_v2_frame(seq, temp_sample):
    now = int(time.time() * 1000)
    s = {
        "cpu:system": {"state": "ok", "sampledAt": now, "sampleIntervalMs": 5000, "unit": "percent", "value": 18.4, "values": {"cores": 12}},
        "memory:system": {"state": "ok", "sampledAt": now, "sampleIntervalMs": 5000, "unit": "percent", "value": None, "values": {"pct": 58.2, "used": 28 * 1024**3, "total": 48 * 1024**3}},
        "storage:system": {"state": "ok", "sampledAt": now, "sampleIntervalMs": 60000, "unit": "bytes", "value": 420 * 1024**3, "values": {}},
        "network:system": {"state": "ok", "sampledAt": now, "sampleIntervalMs": 5000, "unit": "bytes/s", "value": None, "values": {"rx": 184320, "tx": 40960, "rxTotal": 280 * 1024**2, "txTotal": 42 * 1024**2}},
        "gpu:system": {"state": "ok", "sampledAt": now, "sampleIntervalMs": 5000, "unit": "percent", "value": 14, "values": {}},
        "temperature:system": dict(temp_sample, sampledAt=now, sampleIntervalMs=10000),
        "battery:system": {"state": "ok", "sampledAt": now, "sampleIntervalMs": 30000, "unit": "percent", "value": 84, "values": {"external": True}},
        "processes:system": {"state": "ok", "sampledAt": now, "sampleIntervalMs": 5000, "unit": "count", "value": 312},
        "uptime:system": {"state": "ok", "sampledAt": now, "sampleIntervalMs": 5000, "unit": "seconds", "value": 94200},
    }
    return {
        "v": 1, "ts": now,
        "cpu": {"state": "ok", "pct": 18.4, "cores": 12, "load": [1.42, 1.88, 2.05], "sampledAt": now},
        "mem": {"state": "ok", "total": 48 * 1024**3, "used": 28 * 1024**3, "avail": 20 * 1024**3, "pct": 58.2, "wired": 8 * 1024**3, "swap_total": 0, "swap_used": 0, "sampledAt": now},
        "disk": {"state": "ok", "sampledAt": now, "vols": [
            {"id": "/", "name": "Macintosh HD", "mount": "/", "role": "system", "total": 1000 * 1024**3, "used": 420 * 1024**3, "avail": 580 * 1024**3, "free_pct": 58.0},
            {"id": "/System/Volumes/Data", "name": "Data", "mount": "/System/Volumes/Data", "role": "project", "total": 1000 * 1024**3, "used": 420 * 1024**3, "avail": 580 * 1024**3, "free_pct": 58.0},
        ], "projects": []},
        "v2": {"v": 2, "gen": 1, "seq": seq, "ts": now, "caps": {"cpu:system": "available", "temperature:system": "available" if temp_sample.get("state") == "ok" else "unavailable"}, "s": s},
    }


def make_scenarios():
    base = {
        "apiVersion": 1, "source": None, "version": None, "pinnedVersion": "2.72.0", "updateAvailable": False,
        "platform": {"os": "darwin", "arch": "arm64", "target": "darwin-arm64", "supported": True, "reason": None},
        "asset": {"id": "darwin-arm64", "name": "fastfetch-macos-universal.zip", "bytes": 2120897},
        "elevated": False, "operation": None, "lastOperation": None, "external": [], "error": None,
    }
    t_absent = {"state": "unavailable", "reason": "fastfetch-not-installed", "unit": "celsius", "source": "none"}
    t_both = {"state": "ok", "unit": "celsius", "source": "fastfetch", "coverage": "cpu+gpu", "value": 52.6,
              "values": {"primaryKind": "cpu", "sensorKind": "smc", "sensors": [{"name": "CPU", "c": 52.6, "cpu": True, "kind": "cpu"}, {"name": "Apple M4 GPU", "c": 46.2, "cpu": False, "kind": "gpu"}]}}
    t_gpu = {"state": "ok", "quality": "partial", "unit": "celsius", "source": "fastfetch", "coverage": "gpu-only", "value": 46.2,
             "values": {"primaryKind": "gpu", "sensorKind": "elevated-gpu-only", "sensors": [{"name": "AMD Radeon RX 7800 XT", "c": 46.2, "cpu": False, "kind": "gpu"}]}}
    t_none = {"state": "unavailable", "reason": "no-sensor", "unit": "celsius", "source": "fastfetch", "coverage": "none"}

    return [
        ("absent", dict(base, component="absent", sensor="unknown"), t_absent, False),
        ("downloading", dict(base, component="installing", sensor="unknown",
                             operation={"id": "op-dl-1", "generation": 1, "kind": "install", "phase": "downloading",
                                        "receivedBytes": 1272538, "totalBytes": 2120897, "cancellable": True, "startedAt": 1, "errorCode": None}), t_absent, False),
        ("ready-available", dict(base, component="ready", sensor="available", source="managed", version="2.72.0"), t_both, False),
        ("gpu-only", dict(base, component="ready", sensor="partial", source="managed", version="2.72.0", elevated=True), t_gpu, False),
        ("no-sensor", dict(base, component="ready", sensor="unavailable", source="managed", version="2.72.0"), t_none, False),
        ("checksum-mismatch", dict(base, component="failed", sensor="unknown", error="checksum-mismatch",
                                   lastOperation={"id": "op-fail-1", "kind": "install", "phase": "failed", "errorCode": "checksum-mismatch", "endedAt": 2}), t_absent, False),
        ("external-found", dict(base, component="external-found", sensor="unknown",
                                external=[{"candidateId": "cand-hb-1", "label": "homebrew-arm"}]), t_absent, False),
        ("verifying", dict(base, component="installing", sensor="unknown",
                           operation={"id": "op-ver-1", "generation": 1, "kind": "install", "phase": "verifying",
                                      "receivedBytes": 2120897, "totalBytes": 2120897, "cancellable": True, "startedAt": 1, "errorCode": None}), t_absent, False),
        ("extracting", dict(base, component="installing", sensor="unknown",
                            operation={"id": "op-ext-1", "generation": 1, "kind": "install", "phase": "extracting",
                                       "receivedBytes": 2120897, "totalBytes": 2120897, "cancellable": True, "startedAt": 1, "errorCode": None}), t_absent, False),
        ("testing", dict(base, component="installing", sensor="unknown",
                         operation={"id": "op-tst-1", "generation": 1, "kind": "install", "phase": "testing",
                                    "receivedBytes": 2120897, "totalBytes": 2120897, "cancellable": True, "startedAt": 1, "errorCode": None}), t_absent, False),
        ("committing", dict(base, component="installing", sensor="unknown",
                            operation={"id": "op-cmt-1", "generation": 1, "kind": "install", "phase": "committing",
                                       "receivedBytes": 2120897, "totalBytes": 2120897, "cancellable": False, "startedAt": 1, "errorCode": None}), t_absent, False),
        ("ready-updating", dict(base, component="ready", sensor="available", source="managed", version="2.71.0", updateAvailable=True,
                                operation={"id": "op-upd-1", "generation": 1, "kind": "update", "phase": "downloading",
                                           "receivedBytes": 1060449, "totalBytes": 2120897, "cancellable": True, "startedAt": 1, "errorCode": None}), t_both, False),
        ("ready-update-failed", dict(base, component="ready", sensor="available", source="managed", version="2.71.0", updateAvailable=True,
                                     lastOperation={"id": "op-uf-1", "kind": "update", "phase": "failed", "errorCode": "network-timeout", "endedAt": 3}), t_both, False),
        ("unsupported-linux", dict(base, component="unsupported", sensor="unknown",
                                   platform={"os": "linux", "arch": "x64", "target": None, "supported": False, "reason": "linux-hwmon"}, asset=None), t_absent, False),
        ("ready-en", dict(base, component="ready", sensor="available", source="managed", version="2.72.0"), t_both, False),
        ("old-loader", dict(base, component="absent", sensor="unknown"), t_absent, True),
    ]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    args = ap.parse_args()
    out_dir = pathlib.Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    overlay_path = ROOT / "overlay.js"
    if not overlay_path.is_file():
        raise SystemExit("缺少 overlay.js，请先运行 python3 scripts/build_overlay.py")

    chrome = find_chrome()
    port = pick_free_port()
    work = pathlib.Path(tempfile.mkdtemp(prefix="ff-fixture-"))
    host = (ROOT / "tests" / "speed-tooltip-host" / "host.html").read_text(encoding="utf-8")
    page_html = host.replace("__OVERLAY_URL__", overlay_path.as_uri())
    m = re.search(r"<body[^>]*>", page_html)
    if not m:
        raise RuntimeError("host.html 缺少 <body>")
    page_html = page_html[:m.end()] + "\n" + HEADER_HTML + page_html[m.end():]
    page_file = work / "host.html"
    page_file.write_text(page_html, encoding="utf-8")

    proc = subprocess.Popen(
        [
            chrome, "--headless=new", f"--remote-debugging-port={port}",
            f"--user-data-dir={work / 'profile'}", "--no-first-run", "--no-default-browser-check",
            "--window-size=1440,960", "--disable-gpu", page_file.as_uri(),
        ],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    cdp = None
    try:
        ws_url = None
        for _ in range(50):
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=1) as resp:
                    pages = [p for p in json.loads(resp.read().decode("utf-8")) if p.get("type") == "page"]
                    if pages:
                        ws_url = pages[0]["webSocketDebuggerUrl"]
                        break
            except Exception:
                time.sleep(0.2)
        if not ws_url:
            raise RuntimeError("无头 Chrome CDP 端口未就绪")

        cdp = MiniCDP(ws_url)
        cdp.call("Page.enable")
        cdp.call("Runtime.enable")
        for _ in range(50):
            if cdp.eval_js("!!(window.__zusageRc && window.__zusageFastfetch)"):
                break
            time.sleep(0.2)
        else:
            raise RuntimeError("overlay 未在预期时间内初始化")

        cdp.eval_js("window.__zusageRc.setCfg({enabled:true, metrics:{temperature:true}});")
        cdp.eval_js("""(() => {
          window.__ffFixtureErrors = [];
          window.addEventListener('error', (e) => window.__ffFixtureErrors.push(String(e.message || e)));
          document.querySelector('.zu-gear').click();
          const nav = document.querySelector('.zu-navitem[data-sec="resmon"]');
          if (nav) nav.click();
          const tab = document.querySelector('[data-zu-rc-tab="resources"]');
          if (tab) tab.click();
          return true;
        })()""")
        time.sleep(0.5)

        seq = 1
        ff_seq = 1
        results = []
        widths = [
            ("w320", 480, 900, 320),
            ("w480", 640, 900, 480),
            ("wide", 1440, 960, 0),
        ]

        for name, snap, temp_sample, is_old_loader in make_scenarios():
            if name.endswith("-en"):
                cdp.eval_js("""(() => {
                  const sel = document.querySelector('select[data-k="lang"]');
                  if (sel) { sel.value = 'en'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
                })()""")
                time.sleep(0.1)
            if is_old_loader:
                cdp.eval_js("""(() => {
                  const reqs = window.__zusagePluginRequests || [];
                  const id = 'ff-old-loader-probe';
                  window.__zusagePluginResult({ id, ok: false, error: 'unknown resmon action' });
                  if (typeof window.__zusageFastfetch === 'function') {
                    // 借由真实请求路径触发 restart-required
                    const prev = window.__zusagePluginRequests.length;
                    const tab = document.querySelector('[data-zu-rc-tab="resources"]');
                    if (tab) tab.click();
                    for (let i = 0; i < window.__zusagePluginRequests.length; i++) {
                      const r = window.__zusagePluginRequests[i];
                      if (r && r.action === 'resmon-fastfetch-status' && r.requestId) {
                        window.__zusagePluginResult({ id: r.requestId, ok: false, error: 'unknown resmon action' });
                      }
                    }
                  }
                })()""")
                # 若因 1s 节流未发新请求，再通过一次 detect 按钮触发旧 loader 回复
                cdp.eval_js("""(() => {
                  const btn = document.querySelector('[data-zu-rc-ff-act="detect"]');
                  if (btn && !btn.disabled) btn.click();
                  const reqs = window.__zusagePluginRequests || [];
                  for (let i = 0; i < reqs.length; i++) {
                    const r = reqs[i];
                    if (r && /^resmon-fastfetch-/.test(r.action) && r.requestId) {
                      window.__zusagePluginResult({ id: r.requestId, ok: false, error: 'unknown resmon action' });
                    }
                  }
                })()""")
            else:
                ff_seq += 1
                s_push = dict(snap, seq=ff_seq)
                cdp.eval_js(f"window.__zusageFastfetch({json.dumps(s_push, ensure_ascii=False)})")

            seq += 1
            cdp.eval_js(f"window.__zusageSysmon({json.dumps(build_v2_frame(seq, temp_sample), ensure_ascii=False)})")
            time.sleep(0.15)

            for theme in ("dark", "light"):
                cdp.eval_js(f"window.__zuSetTheme({json.dumps(theme)})")
                for w_tag, vw, vh, panel_w in widths:
                    cdp.call("Emulation.setDeviceMetricsOverride", {
                        "width": vw, "height": vh, "deviceScaleFactor": 2, "mobile": False,
                    })
                    cdp.eval_js(f"""(() => {{
                      const p = document.querySelector('.zusage-panel.zu-settings');
                      if (p) {{
                        if ({panel_w} > 0) {{
                          p.style.width = '{panel_w}px';
                          p.style.maxWidth = '{panel_w}px';
                          p.style.minWidth = '0';
                        }} else {{
                          p.style.width = '';
                          p.style.maxWidth = '';
                          p.style.minWidth = '';
                        }}
                      }}
                      const card = document.querySelector('[data-zu-rc-ff-card]');
                      if (card) card.scrollIntoView({{ block: 'nearest' }});
                    }})()""")
                    time.sleep(0.12)
                    geom = cdp.eval_js("""(() => {
                      const card = document.querySelector('[data-zu-rc-ff-card]');
                      if (!card) return null;
                      const r = card.getBoundingClientRect();
                      const btns = card.querySelector('.zu-rc-ff-btns');
                      const bRects = Array.from(card.querySelectorAll('button')).map((b) => {
                        const br = b.getBoundingClientRect();
                        return { text: b.textContent.trim(), rightOverflow: br.right > r.right + 1.5 };
                      });
                      return {
                        x: Math.max(0, r.left - 8), y: Math.max(0, r.top - 8),
                        w: Math.max(10, r.width + 16), h: Math.max(10, r.height + 16),
                        scrollW: card.scrollWidth, clientW: card.clientWidth,
                        overflowX: card.scrollWidth > card.clientWidth + 1,
                        btnsOverflowX: btns ? (btns.scrollWidth > btns.clientWidth + 1) : false,
                        btnClipped: bRects.some((x) => x.rightOverflow),
                        badge: (card.querySelector('.zu-rc-ff-badge') || {}).textContent || '',
                      };
                    })()""")
                    fname = f"ff-{name}-{theme}-{w_tag}.png"
                    if not geom:
                        results.append({"file": fname, "status": "FAIL", "reason": "未找到卡片节点"})
                        continue
                    shot = cdp.call("Page.captureScreenshot", {
                        "format": "png",
                        "clip": {"x": geom["x"], "y": geom["y"], "width": geom["w"], "height": geom["h"], "scale": 1},
                    })
                    (out_dir / fname).write_bytes(base64.b64decode(shot["data"]))
                    ok = not geom["overflowX"] and not geom["btnsOverflowX"] and not geom["btnClipped"]
                    results.append({
                        "file": fname, "state": name, "theme": theme, "width": w_tag,
                        "status": "PASS" if ok else "WARN_OVERFLOW",
                        "badge": geom["badge"], "scrollW": geom["scrollW"], "clientW": geom["clientW"],
                        "overflowX": geom["overflowX"], "btnClipped": geom["btnClipped"],
                    })

            # 额外截 absent / gpu-only / no-sensor 的系统页 Tooltip（深/浅色宽屏；截前先关设置面板防遮挡）
            if name in ("absent", "gpu-only", "no-sensor"):
                cdp.call("Emulation.setDeviceMetricsOverride", {"width": 1440, "height": 960, "deviceScaleFactor": 2, "mobile": False})
                cdp.eval_js("(() => { const x = document.querySelector('.zusage-panel.open .zu-settings-close'); if (x) x.click(); })()")
                time.sleep(0.15)
                for theme in ("dark", "light"):
                    cdp.eval_js(f"window.__zuSetTheme({json.dumps(theme)}); window.__zusageRc.tip('.zu-rc-root', 'system', '', true);")
                    time.sleep(0.2)
                    tgeom = cdp.eval_js("""(() => {
                      const tip = document.querySelector('.zu-rc-tip');
                      if (!tip) return null;
                      const r = tip.getBoundingClientRect();
                      return { x: Math.max(0, r.left), y: Math.max(0, r.top), w: Math.max(10, r.width), h: Math.min(900, Math.max(10, r.height)), text: tip.textContent.slice(0, 600) };
                    })()""")
                    tfname = f"ff-tip-{name}-{theme}-wide.png"
                    if tgeom:
                        shot = cdp.call("Page.captureScreenshot", {
                            "format": "png",
                            "clip": {"x": tgeom["x"], "y": tgeom["y"], "width": tgeom["w"], "height": tgeom["h"], "scale": 1},
                        })
                        (out_dir / tfname).write_bytes(base64.b64decode(shot["data"]))
                        results.append({"file": tfname, "state": "tip-" + name, "theme": theme, "width": "wide", "status": "PASS"})
                    cdp.eval_js("window.__zusageRc.tipHide();")
                # 截完 Tooltip 恢复打开设置面板的「资源监控」Tab 供后续卡片场景使用
                cdp.eval_js("""(() => {
                  const g = document.querySelector('.zu-gear'); if (g) g.click();
                  const nav = document.querySelector('.zu-navitem[data-sec="resmon"]'); if (nav) nav.click();
                  const tab = document.querySelector('[data-zu-rc-tab="resources"]'); if (tab) tab.click();
                })()""")
                time.sleep(0.2)

        errors = cdp.eval_js("window.__ffFixtureErrors || []") or []
        summary = {
            "kind": "fixture（无头 Chrome 独立调试端口 + QA host.html + 工作树 overlay.js）",
            "total": len(results),
            "pass": sum(1 for r in results if r["status"] == "PASS"),
            "warn": sum(1 for r in results if r["status"] != "PASS"),
            "consoleErrors": errors,
            "results": results,
        }
        (out_dir / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps({"total": summary["total"], "pass": summary["pass"], "warn": summary["warn"], "errors": len(errors), "out": str(out_dir)}, ensure_ascii=False))
        return 0 if summary["warn"] == 0 and not errors else 1
    finally:
        if cdp:
            cdp.close()
        try:
            proc.terminate()
            proc.wait(timeout=5)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
