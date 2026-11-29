#!/usr/bin/env python3
"""live_now.py —— 用户在场并已授权时，在用户真实 ZCode 窗口上跑 42 场景验收的守候进程。

与无人值守版（main_accept_supervisor.py）的差别只在「什么时候起跑、什么时候中止」：
  起跑：屏幕未锁 + 主窗口页面可见（visibilityState）+（键鼠空闲 ≥ IDLE 秒，或 页面没有焦点且系统指针不在窗口范围内）。
        用户在别的应用里干活（ZCode 没焦点、指针不在它上面）不挡起跑。
  中止：运行期间每 5 秒看一次，连续两次满足任一条就给验收进程发 SIGINT（脚本先 restore 再退出）：
        键鼠在动（空闲 < 3 秒）且（页面有焦点 或 指针在窗口范围内）—— 用户真在操作 ZCode；
        页面变为不可见（被盖住时 rAF 停发，量出来的结果不可信）。
其余相同：独立备份配置 → 起「亡羊补牢」守护 → caffeinate → 进程树内存看门狗运行 scripts/resmon_live_accept.cjs --skip P-patches
        → 跑完独立复读配置与备份逐字节比对。被中止就等条件再成立后重跑，直到有一轮完整跑完。

用法：python3 -B live_now.py <工作树根> [--wait-hours 3] [--idle-sec 10] [--port 9229] [--attempts 6]
只连调试端口上标题为 ZCode 的那个页面（主窗口），不碰别的实例；只读指针位置，不生成、不移动任何输入事件。"""
import ctypes
import ctypes.util
import json
import os
import pathlib
import signal
import subprocess
import sys
import time
import urllib.request

WT = pathlib.Path(sys.argv[1]).resolve()
ARG = sys.argv[2:]
WAIT_HOURS = float(ARG[ARG.index("--wait-hours") + 1]) if "--wait-hours" in ARG else 3.0
IDLE_SEC = int(ARG[ARG.index("--idle-sec") + 1]) if "--idle-sec" in ARG else 10
PORT = int(ARG[ARG.index("--port") + 1]) if "--port" in ARG else 9229
ATTEMPTS = int(ARG[ARG.index("--attempts") + 1]) if "--attempts" in ARG else 6
G = pathlib.Path("/tmp/rc-guard")
STATUS = G / "live-now-status.json"
LOG = G / "live-now.log"
PIDFILE = G / "live-now-node.pid"
LS_KEYS = ["zusage3.show", "zusage3.sysmonCfg", "zusage3.sec", "zusage3.resTab"]

_cg = ctypes.CDLL(ctypes.util.find_library("CoreGraphics"))
_cf = ctypes.CDLL(ctypes.util.find_library("CoreFoundation"))


class CGPoint(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]


_cg.CGEventCreate.restype = ctypes.c_void_p
_cg.CGEventCreate.argtypes = [ctypes.c_void_p]
_cg.CGEventGetLocation.restype = CGPoint
_cg.CGEventGetLocation.argtypes = [ctypes.c_void_p]
_cf.CFRelease.argtypes = [ctypes.c_void_p]


def log(msg):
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
    STATUS.write_text(json.dumps(cur, ensure_ascii=False, indent=2), encoding="utf-8")


def pointer():
    ev = _cg.CGEventCreate(None)
    try:
        p = _cg.CGEventGetLocation(ev)
        return {"x": p.x, "y": p.y}
    finally:
        _cf.CFRelease(ev)


def hid_idle():
    try:
        return int(subprocess.run([sys.executable, "-B", str(G / "hid_idle.py")], capture_output=True, text=True, timeout=15).stdout.strip() or "-1")
    except Exception:
        return -1


def locked():
    try:
        out = subprocess.run(["ioreg", "-n", "Root", "-d1"], capture_output=True, text=True, timeout=10).stdout
        return "CGSSessionScreenIsLocked" in out
    except Exception:
        return True


def page_ws():
    try:
        with urllib.request.urlopen("http://127.0.0.1:%d/json/list" % PORT, timeout=5) as r:
            targets = json.loads(r.read().decode("utf-8"))
        pages = [t for t in targets if t.get("type") == "page" and t.get("title") == "ZCode"]
        return pages[0].get("webSocketDebuggerUrl") if pages else None
    except Exception:
        return None


def cdp_eval(expr):
    try:
        raw = subprocess.run(["node", str(G / "cdp_eval.cjs"), expr], capture_output=True, text=True, timeout=30).stdout.strip()
        if raw.startswith("EVAL_ERROR"):
            return None
        v = json.loads(raw)
        return json.loads(v) if isinstance(v, str) and v[:1] in "[{" else v
    except Exception:
        return None


def read_ls():
    expr = "(function (keys) { var o = {}; keys.forEach(function (k) { o[k] = localStorage.getItem(k); }); return JSON.stringify(o); })(" + json.dumps(LS_KEYS) + ")"
    return cdp_eval(expr)


def probe():
    """一次只读采样：页面可见性 / 焦点 / 外框（CG 坐标，单位点）/ 指针是否在外框内 / 键鼠空闲秒数。"""
    st = {"ts": time.strftime("%Y-%m-%d %H:%M:%S")}
    try:
        st["locked"] = locked()
        st["idle"] = hid_idle()
        box = cdp_eval("JSON.stringify([window.screenX, window.screenY, window.outerWidth, window.outerHeight, document.visibilityState, document.hasFocus()])")
        if not isinstance(box, list) or len(box) < 6:
            st["ok"] = False
            return st
        st["vis"], st["focus"] = box[4], box[5] is True
        p = pointer()
        m = 8   # 外框外 8 点余量：指针贴着窗口边缘不算在里面
        st["inside"] = (box[0] - m <= p["x"] <= box[0] + box[2] + m) and (box[1] - m <= p["y"] <= box[1] + box[3] + m)
        st["pointer"] = [round(p["x"]), round(p["y"])]
        st["box"] = box[:4]
        st["ok"] = True
    except Exception as e:
        st["ok"] = False
        st["err"] = str(e)
    return st


def can_start(st):
    return (bool(st.get("ok")) and not st.get("locked", True) and st.get("vis") == "visible"
            and (st.get("idle", -1) >= IDLE_SEC or (not st.get("focus") and not st.get("inside"))))


def user_on_zcode(st, prev):
    """连续两次采样：键鼠在动且（页面有焦点 或 指针在窗口范围内）。"""
    def hit(s):
        return bool(s and s.get("ok")) and s["idle"] < 3 and (s["focus"] or s["inside"])
    return hit(st) and hit(prev)


def node_pid():
    try:
        out = subprocess.run(["pgrep", "-f", "node scripts/resmon_live_accept.cjs"], capture_output=True, text=True, timeout=10).stdout.split()
        return int(out[0]) if out else None
    except Exception:
        return None


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def main():
    status(phase="waiting", startedAt=time.strftime("%Y-%m-%d %H:%M:%S"), wt=str(WT), waitHours=WAIT_HOURS, idleSec=IDLE_SEC, attempts=ATTEMPTS)
    log("守候开始（用户在场版）：主窗口可见 +（键鼠空闲 ≥%ds，或 ZCode 无焦点且指针不在窗口内）才起跑；最长等 %.1f 小时，最多 %d 轮" % (IDLE_SEC, WAIT_HOURS, ATTEMPTS))
    deadline = time.time() + WAIT_HOURS * 3600
    attempt = 0
    while attempt < ATTEMPTS:
        # ---- 等起跑条件 ----
        st = None
        while True:
            if time.time() > deadline:
                status(phase="expired", reason="到点仍不满足起跑条件（屏幕锁定 / 主窗口不可见 / 用户一直在操作 ZCode）")
                log("到点退出：始终不满足起跑条件")
                return 0
            if page_ws() is None:
                time.sleep(20)
                continue
            st = probe()
            if can_start(st):
                time.sleep(5)   # 起跑前隔 5 秒再确认一次，避免抓到用户刚停手的一瞬
                st2 = probe()
                if can_start(st2):
                    break
                status(note="二次确认时条件已变，继续守候")
            time.sleep(10)
        backup = read_ls()
        if not isinstance(backup, dict):
            status(note="起跑前读不到配置（CDP 不可用），继续守候")
            time.sleep(20)
            continue
        attempt += 1
        (G / "live-now-config-before.json").write_text(json.dumps(backup, ensure_ascii=False), encoding="utf-8")
        try:
            PIDFILE.unlink()
        except FileNotFoundError:
            pass
        stamp = time.strftime("%Y%m%d-%H%M%S")
        status(phase="running", attempt=attempt, runStartedAt=time.strftime("%Y-%m-%d %H:%M:%S"), backup=str(G / "live-now-config-before.json"), stamp=stamp, startState=st2)
        log("第 %d 轮起跑 %s：%s" % (attempt, stamp, json.dumps(st2, ensure_ascii=False)))

        # 亡羊补牢守护：独立会话，不随本进程被杀
        subprocess.Popen(["node", str(G / "restore_guard.cjs"), str(G / "live-now-config-before.json"), str(PIDFILE), "25", "--port", str(PORT)],
                         stdout=open(G / "live-now-restore-guard.log", "a", encoding="utf-8"), stderr=subprocess.STDOUT, start_new_session=True)
        env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
        cmd = ["caffeinate", "-d", "-i", sys.executable, "-B", str(G / "run.py"), str(WT), "--timeout", "900", "--guard", "--",
               "node", "scripts/resmon_live_accept.cjs", "--skip", "P-patches"]
        proc = subprocess.Popen(cmd, cwd=str(WT), env=env, stdout=open(G / "live-now-stdout.log", "w", encoding="utf-8"), stderr=subprocess.STDOUT)

        def on_signal(signum, frame):
            pid = node_pid()
            if pid:
                try:
                    os.kill(pid, signal.SIGINT)
                except OSError:
                    pass
            status(signalled=signum)
        signal.signal(signal.SIGTERM, on_signal)
        signal.signal(signal.SIGINT, on_signal)
        for _ in range(60):
            pid = node_pid()
            if pid:
                PIDFILE.write_text(str(pid))
                break
            time.sleep(0.5)

        prev = None
        hits = 0
        why = None
        while proc.poll() is None:
            time.sleep(5)
            cur = probe()
            interrupt = None
            if cur.get("ok") and cur["vis"] != "visible":
                interrupt = "主窗口变为不可见（被盖住时 rAF 停发，结果不可信）"
            elif user_on_zcode(cur, prev):
                interrupt = "用户在操作 ZCode（键鼠在动且页面有焦点或指针在窗口内）"
            hits = hits + 1 if interrupt else 0
            prev = cur
            if hits >= 2:
                why = interrupt
                break
        if why:
            log("中止第 %d 轮：%s；给验收进程发 SIGINT（脚本先 restore 再退出）" % (attempt, why))
            status(userInterrupt=why)
            pid = node_pid()
            if pid:
                try:
                    os.kill(pid, signal.SIGINT)
                except OSError:
                    pass
            try:
                proc.wait(timeout=90)
            except subprocess.TimeoutExpired:
                pass
        rc = proc.wait()
        time.sleep(2)
        try:
            PIDFILE.unlink()
        except FileNotFoundError:
            pass
        after = read_ls()
        same = isinstance(after, dict) and all(after.get(k) == backup.get(k) for k in LS_KEYS)
        log("第 %d 轮结束：exit=%s 中止=%s 配置与备份逐字节一致=%s" % (attempt, rc, bool(why), same))
        status(exitCode=rc, interruptedByUser=bool(why), interruptReason=why, configRestored=same, runEndedAt=time.strftime("%Y-%m-%d %H:%M:%S"),
               diffKeys=[k for k in LS_KEYS if not (isinstance(after, dict) and after.get(k) == backup.get(k))])
        if not why:
            status(phase="done")
            return 0 if same else 2
        if not same:
            status(phase="failed", reason="被中止后配置与备份不一致")
            return 2
        time.sleep(15)
    status(phase="exhausted", reason="%d 轮都被中止" % ATTEMPTS)
    return 3


if __name__ == "__main__":
    sys.exit(main())
