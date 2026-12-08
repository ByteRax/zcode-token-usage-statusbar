# -*- coding: utf-8 -*-
"""usage_mcp.py stdio 用例共用的子进程会话夹具。

原住在 tests/test_usage_mcp_stdio.py；test_usage_mcp_takeover.py 也要真拉起服务子进程，
按 CV-42（测试文件之间不写 from test_xxx import）拆到 helpers，经包路径导入。
真子进程走一遍 initialize / tools/list 的契约用例仍在 test_usage_mcp_stdio.py：
插件 .mcp.json 由宿主预置的 zcode-python 直接拉起 usage_mcp.py，中间不再有启动器
（issue #486 / PR #487）。

Windows 文本模式默认把 \\n 翻成 \\r\\n，宿主按行分帧，帧尾必须保持 LF。POSIX 的文本模式
不翻译，只靠真跑永远咬不到：TEXT_MODE 给子进程换上一个开着 \\n→\\r\\n 翻译的文本
stdout（与 Windows 文本模式同一个后果），再由脚本自己的 reconfigure(newline="\\n")
收尾——把那一行改坏，任何平台都会红。

入站是同一个后果的另一面：宿主按 UTF-8 写帧，而宿主只给工具 shell 与 hooks 的执行环境
注入 PYTHONUTF8，MCP 子进程拿不到这层注入，中文 Windows 的管道 stdin 默认按区域代码页
（GBK）解码。UTF-8 环境的机器同样只靠真跑咬不到：LEGACY_STDIN 给子进程钉一个传统
代码页，再由脚本自己的 reconfigure(encoding="utf-8") 收尾。

启动入口拷到临时运行目录（带自己的 config.json）再拉起：zusage 的 CONFIG_PATH 就是
脚本目录的 config.json，`--dev` 布局的检出根上若有一份带 hosts.zcode.db_path 的配置，
查库用例会读真实库、启动自愈会读到真实的 asar_path。HOME 也指向临时目录。用量库只碰
这里现建的临时库。
"""
import json
import os
import queue
import subprocess
import threading
import time

# usage_mcp 的同目录依赖（zusage → usage_stats / token_pricing）；拷进临时运行目录再拉起
RUNTIME = ("usage_mcp.py", "zusage.py", "usage_stats.py", "token_pricing.py")
NO_WINDOW = 0x08000000 if os.name == "nt" else 0
# 中文 Windows 上管道 stdin 按区域代码页（GBK）解码；这里再钉 `:strict`，让畸形字节在未修
# 代码上必崩、咬合不依赖机器。宿主只给工具 shell 与 hooks 注入 PYTHONUTF8，脚本不自己钉
# UTF-8 就按它解码入站帧。stdout/stderr 随后由脚本的 reconfigure 接管。
LEGACY_STDIN = {"PYTHONIOENCODING": "gbk:strict"}


def child_env(home):
    """剥掉宿主、插件与 Python 自己的环境变量（ZCODE_ASAR 会让启动自愈真去动宿主），
    HOME 指向临时目录，禁写字节码：不在仓库或插件目录留下 __pycache__。"""
    env = {name: value for name, value in os.environ.items()
           if not name.startswith(("ZCODE_", "ZUSAGE_", "PYTHON"))
           and name.upper() not in ("HOME", "USERPROFILE")}
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env["HOME"] = env["USERPROFILE"] = str(home)
    return env


class Session:
    """一行一个 JSON 对象的 stdio 会话：后台线程收 stdout，按 id 取响应。"""

    def __init__(self, argv, home, env=None):
        self.proc = subprocess.Popen(
            argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            env=child_env(home) if env is None else env, cwd=str(home), creationflags=NO_WINDOW)
        self.raw = bytearray()
        self.errors = []
        self.lines = queue.Queue()
        self.readers = [
            threading.Thread(target=self._read_stdout, daemon=True),
            threading.Thread(target=self._read, args=(self.proc.stderr, self.errors.append),
                             daemon=True),
        ]
        for reader in self.readers:
            reader.start()

    def stop(self):
        if self.proc.poll() is None:
            self.proc.kill()
            self.proc.wait()
        self.drain()
        for stream in (self.proc.stdin, self.proc.stdout, self.proc.stderr):
            stream.close()

    @staticmethod
    def _read(stream, sink):
        for line in iter(stream.readline, b""):
            sink(line)

    def _read_stdout(self):
        for line in iter(self.proc.stdout.readline, b""):
            self.raw.extend(line)
            self.lines.put(line)
        self.lines.put(None)   # EOF：server 已退出

    def send(self, **frame):
        # 宿主侧是 JSON.stringify：非 ASCII 原样上线，不转义成 \uXXXX。
        self.proc.stdin.write((json.dumps(frame, ensure_ascii=False) + "\n").encode("utf-8"))
        self.proc.stdin.flush()

    def send_raw(self, data):
        """按字节直写：畸形帧不经 json.dumps。"""
        self.proc.stdin.write(data)
        self.proc.stdin.flush()

    def response(self, req_id, timeout=20):
        """等到指定 id 的响应；stdout 上路过的每一行都必须是 JSON 对象。"""
        deadline = time.monotonic() + timeout
        try:
            while True:
                line = self.lines.get(timeout=max(deadline - time.monotonic(), 0.01))
                if line is None:
                    raise AssertionError(
                        "server 在答复 id=%r 前退出；stderr=%r"
                        % (req_id, b"".join(self.errors)[-400:]))
                frame = json.loads(line)
                if frame.get("id") == req_id:
                    return frame
        except queue.Empty:
            raise AssertionError(
                "等待 id=%r 超时；stdout=%r" % (req_id, bytes(self.raw)[-400:]))

    def drain(self):
        """server 退出后管道写端随之关闭，读取线程自然到 EOF。"""
        for reader in self.readers:
            reader.join(timeout=10)

    def close(self):
        """关 stdin，等 server 退出与两路输出读尽，返回退出码。"""
        try:
            self.proc.stdin.close()
        except OSError:
            pass   # server 已死；退出码由下面的 wait 判定
        try:
            code = self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            raise AssertionError("关掉 stdin 后 server 没有退出；stderr=%r"
                                 % b"".join(self.errors)[-400:])
        self.drain()
        return code
