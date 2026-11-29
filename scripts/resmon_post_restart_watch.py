#!/usr/bin/env python3
"""resmon_post_restart_watch.py —— 守候 ZCode 主客户端重启，重启后自动在主窗口上验证 resmon-* 主进程动作。

冷文件 inject-main.cjs 只有完全退出并重启 ZCode 才会加载，而助手不能替用户重启（会终止会话）。本脚本在后台
等：ZCode 主进程换成新的（= 用户重启了）之后，用 scripts/resmon_live_actions.cjs 在主窗口（端口 9229）上跑一遍
无副作用的动作验证，结果落到 <out>/latest/，状态写到 <out>/status.json。等待期间只看进程表，不连调试端口。

用法：python3 -B scripts/resmon_post_restart_watch.py <工作树根> [--wait-hours 48] [--out <目录>] [--port 9229] [--allow-writes]
      [--baseline-pid N ...]（仅自测：把给定的进程号当作「重启前」的基线）[--ready-wait-sec 900]（检测到重启后等就绪的上限）
停止：pkill -f resmon_post_restart_watch。QA 用，非分发清单成员。

主客户端的识别：在调试端口（默认 9229，冷文件把它固定下来）上监听的那个进程。2026-11-29 的第一版按「进程表里
comm 为 ZCode 的进程」识别，把用第二实例配方起的隔离副本也当成了新主进程、误报重启——副本用的是别的端口，
按监听者识别就不会混进来。任何异常都写进 status.json 与 watch.log，不静默退出。"""
import json
import pathlib
import signal
import subprocess
import sys
import time

WT = pathlib.Path(sys.argv[1]).resolve()
ARG = sys.argv[2:]
WAIT_HOURS = float(ARG[ARG.index("--wait-hours") + 1]) if "--wait-hours" in ARG else 48.0
PORT = ARG[ARG.index("--port") + 1] if "--port" in ARG else "9229"
ALLOW_WRITES = "--allow-writes" in ARG
READY_WAIT_SEC = float(ARG[ARG.index("--ready-wait-sec") + 1]) if "--ready-wait-sec" in ARG else 900.0
def _vals_after(flag):
    out, i = [], ARG.index(flag) + 1
    while i < len(ARG) and not ARG[i].startswith("--"):
        out.append(ARG[i]); i += 1
    return out
FORCE_BASELINE = [int(x) for x in _vals_after("--baseline-pid")] if "--baseline-pid" in ARG else None
OUT = pathlib.Path(ARG[ARG.index("--out") + 1]).resolve() if "--out" in ARG else WT / "specs" / "zcode-resource-performance-kit" / "evidence" / "accept-main-process"
MARKER = pathlib.Path.home() / ".zcode" / "zcode-token-usage-statusbar" / ".plugin-restart-required"
STATUS = OUT / "status.json"
LOG = OUT / "watch.log"


def log(msg):
    OUT.mkdir(parents=True, exist_ok=True)
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(time.strftime("%Y-%m-%d %H:%M:%S") + " " + msg + "\n")


def status(**kv):
    cur = {}
    try:
        cur = json.loads(STATUS.read_text(encoding="utf-8"))
    except Exception:
        cur = {}
    cur.update(kv)
    cur["updatedAt"] = time.strftime("%Y-%m-%d %H:%M:%S")
    OUT.mkdir(parents=True, exist_ok=True)
    STATUS.write_text(json.dumps(cur, ensure_ascii=False, indent=2), encoding="utf-8")


def zcode_main_pids():
    """主客户端 = 在调试端口上监听的那个进程。重启进行中端口没人听 → 空集（不构成检测）。"""
    try:
        out = subprocess.run(["lsof", "-nP", "-iTCP:" + str(PORT), "-sTCP:LISTEN", "-t"], capture_output=True, text=True, timeout=15).stdout
        return {int(x) for x in out.split()}
    except Exception:
        return set()


def run_actions():
    """跑一次动作验证，返回 (退出码, 输出)。任何情况都在 300 秒内返回，不因子进程或管道挂住。"""
    cmd = ["node", str(WT / "scripts" / "resmon_live_actions.cjs"), "--port", PORT, "--out", str(OUT / "latest"), "--wait-ready-ms", "30000"]
    if ALLOW_WRITES:
        cmd.append("--allow-writes")
    proc = subprocess.Popen(cmd, cwd=str(WT), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        out, err = proc.communicate(timeout=270)
        code = proc.returncode
    except subprocess.TimeoutExpired:
        try:
            proc.kill()
        except Exception:
            pass
        try:
            out, err = proc.communicate(timeout=20)
        except Exception:
            out, err = "", ""
        code = -1
    return code, ((out or "") + (err or "")).strip()


def watch():
    baseline = set(FORCE_BASELINE) if FORCE_BASELINE is not None else zcode_main_pids()
    # 起跑即重写状态：不留上一次运行（含误报）的 restartDetectedAt / newPid 之类残键
    try:
        OUT.mkdir(parents=True, exist_ok=True)
        STATUS.write_text(json.dumps({"phase": "waiting", "startedAt": time.strftime("%Y-%m-%d %H:%M:%S"), "baselinePids": sorted(baseline),
                                      "waitHours": WAIT_HOURS, "identifyBy": "listener-on-port-" + str(PORT),
                                      "note": "等待 ZCode 主客户端换新（= 用户完全重启）；重启后自动在主窗口验证 resmon-* 动作"}, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception as e:
        log("写初始状态失败（忽略）：%s" % e)
    log("守候开始：在 %s 端口监听的 ZCode 主进程 %s；最长等 %.0f 小时" % (PORT, sorted(baseline) or "无", WAIT_HOURS))
    deadline = time.time() + WAIT_HOURS * 3600
    new_pid = None
    while time.time() < deadline:
        now = zcode_main_pids()
        fresh = now - baseline if baseline else now
        if fresh:
            new_pid = sorted(fresh)[0]
            break
        time.sleep(20)
    if new_pid is None:
        status(phase="expired", reason="到点仍没有检测到 ZCode 重启")
        log("到点退出：没有检测到重启")
        return 0
    status(phase="restart-detected", restartDetectedAt=time.strftime("%Y-%m-%d %H:%M:%S"), newPid=new_pid)
    log("检测到新的 ZCode 主进程 %d（端口 %s 的新监听者）" % (new_pid, PORT))
    # 给冷文件加载、浮层注入留时间；最多等 READY_WAIT_SEC。退出码 3 = 还没就绪（冷文件没生效或页面没起来）
    ready_deadline = time.time() + READY_WAIT_SEC
    last = None
    while time.time() < ready_deadline:
        code, out = run_actions()
        last = {"at": time.strftime("%Y-%m-%d %H:%M:%S"), "exitCode": code, "output": out[:400]}
        log("验证脚本退出码 %s：%s" % (code, out[:200]))
        status(phase="verifying", lastRun=last)
        if code != 3:
            break
        time.sleep(45)
    time.sleep(20)   # 给 loader 一个热 tick 去 ack 待重启标记
    try:
        marker = MARKER.exists()
    except Exception:
        marker = None
    try:
        counts = json.loads((OUT / "latest" / "summary.json").read_text(encoding="utf-8")).get("counts")
    except Exception:
        counts = None
    if last and last["exitCode"] == 0:
        status(phase="done", restartVerifiedAt=time.strftime("%Y-%m-%d %H:%M:%S"), counts=counts, restartMarkerStillPresent=marker, lastRun=last)
        log("完成：主窗口上的 resmon-* 动作验证通过；待重启标记仍在=%s" % marker)
        return 0
    status(phase="failed" if (last and last["exitCode"] == 1) else "not-ready", counts=counts, restartMarkerStillPresent=marker, lastRun=last,
           reason="验证脚本最后一次退出码 %s" % (last["exitCode"] if last else "?"))
    log("结束：未通过或未就绪，见 status.json")
    return 1


def main():
    def on_signal(signum, frame):   # 被外部终止时在日志里留下原因（默认处理是静默消失）
        log("收到信号 %s，退出" % signum)
        status(phase="failed", reason="守候进程收到信号 %s 后退出" % signum)
        sys.exit(128 + signum)
    for name in ("SIGTERM", "SIGINT", "SIGHUP"):
        try:
            signal.signal(getattr(signal, name), on_signal)
        except (AttributeError, ValueError, OSError):
            pass
    try:
        return watch()
    except BaseException as e:   # 任何异常都落盘，不让守候静默消失、状态停在半路
        try:
            status(phase="failed", reason="守候脚本异常：%s: %s" % (type(e).__name__, e))
            log("异常退出：%s: %s" % (type(e).__name__, e))
        except Exception:
            pass
        return 2


if __name__ == "__main__":
    sys.exit(main())
