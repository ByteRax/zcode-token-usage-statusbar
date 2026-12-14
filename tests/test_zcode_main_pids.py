# -*- coding: utf-8 -*-
"""ZCode 主进程探测：patch_install.zcode_main_pids 与走它的三个调用方（2026-12-14）。

macOS 27.2 上 pgrep 的进程表里没有正在运行的 ZCode 主进程（ps 与 lsappinfo 都看得到），只信 pgrep 会把
「在跑」判成「没跑」：macOS 自愈被守卫挡掉，安装与升级把「客户端已退出」当成已成立。探测函数先 pgrep，没命中
再用 ps 兜底。三种结果：有主进程 → PID 列表；没有 → []；探测不可用或自身出错 → None。
client_running 把 None 当「在跑」（走安全路径），_zcode_main_pid_starts 把 None 当「探测失败」，
install_monitor.zcode_pids 把 None 原样交给调用方（与「客户端仍在跑」同一安全侧）。
ps 的两种不行要分开：这台机器没有 ps → 只信 pgrep（[]，它是改动前的唯一依据）；ps 在却没跑成、超时或
不认参数 → 探测故障（None）。"""
import contextlib
import importlib.util
import os
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parent.parent
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))


def module(name, file):
    spec = importlib.util.spec_from_file_location(name, file)
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


pi = module("patch_install", REPO / "patch_install.py")   # 用真名加载：install_monitor.zcode_pids 里按这个名字导入
monitor = module("install_monitor_under_pids_test", REPO / "install_monitor.py")
LSTART = "23822 Mon Dec 14 09:18:34 2026\n"
PS_TABLE = ("  23901 zcode-host-local-1\n"
            "23822 ZCode\n"
            " 23880 /Applications/ZCode.app/Contents/Frameworks/ZCode Helper.app/Contents/MacOS/ZCode Helper\n"
            "7777 /opt/elsewhere/ZCode\n"
            "not-a-pid ZCode\n")   # 畸形行：首列不是数字，跳过
NOBODY = "  23901 zcode-cli\n 23880 .../ZCode Helper (Renderer)\n"
PS_ARGV = ["ps", "-axo", "pid=,comm="]
PS_KWARGS = {"capture_output": True, "text": True, "errors": "replace", "timeout": 10}


def result(returncode=0, stdout=b""):
    return mock.Mock(returncode=returncode, stdout=stdout)


def pgrep_hit(*pids):
    return result(0, "".join("%d\n" % pid for pid in pids).encode())


# pgrep 那次调用不带 text：真实 stdout 是字节。ps 那次带 text：真实 stdout 是字符串
PGREP_MISS = result(1, b"")
PS_SEES_IT = result(0, PS_TABLE)
PS_TIMEOUT = subprocess.TimeoutExpired(cmd="ps", timeout=10)


def monitor_probe():
    """监控脚本走同一份探测：按真名导入 patch_install，并让它走 macOS/Linux 分支。"""
    stack = contextlib.ExitStack()
    stack.enter_context(mock.patch.object(monitor.os, "name", "posix"))
    stack.enter_context(mock.patch.dict(sys.modules, {"patch_install": pi}))
    return stack


class ZcodeMainPidsTests(unittest.TestCase):
    def probe(self, *outcomes):
        """按调用顺序交出 subprocess.run 的结果。备足两轮：zcode_main_pids 与 client_running 各探测一次。
        每条用例都核对调用次数——结果用完之后 client_running 会把「多出来的调用」抛的异常吞成 True，不数次数就会假绿。"""
        return mock.patch.object(pi.subprocess, "run", side_effect=[*outcomes, *outcomes])

    def test_pgrep_hit_returns_pids_without_asking_ps(self):
        with mock.patch.object(pi, "IS_WIN", False), self.probe(pgrep_hit(23822, 4242)) as run:
            self.assertEqual(pi.zcode_main_pids(), [23822, 4242])
            self.assertEqual(run.call_count, 1)
            self.assertEqual(run.call_args.args[0], ["pgrep", "-x", "ZCode"])
            self.assertTrue(pi.client_running())
            self.assertEqual(run.call_count, 2)

    def test_pgrep_miss_falls_back_to_ps_and_ignores_helpers_and_similar_names(self):
        # macOS 27.2 的形态：pgrep 没命中，ps 的进程表里有主进程（argv 只有「ZCode」一个词）。
        # 参数整串锁死：丢了 -a、列名或超时，探测都会悄悄变样（ps 挂起时收尾监控会无限阻塞）
        with mock.patch.object(pi, "IS_WIN", False), self.probe(PGREP_MISS, PS_SEES_IT) as run:
            self.assertEqual(pi.zcode_main_pids(), [23822, 7777])
            self.assertEqual(run.call_args_list[1].args[0], PS_ARGV)
            self.assertEqual(run.call_args_list[1].kwargs, PS_KWARGS)
            self.assertTrue(pi.client_running())
            self.assertEqual(run.call_count, 4)

    def test_nobody_running_is_an_empty_list(self):
        with mock.patch.object(pi, "IS_WIN", False), self.probe(PGREP_MISS, result(0, NOBODY)) as run:
            self.assertEqual(pi.zcode_main_pids(), [])
            self.assertFalse(pi.client_running())
            self.assertEqual(run.call_count, 4)

    def test_probe_unavailable_is_none_and_counts_as_running(self):
        # pgrep 缺席、pgrep 自身出错、输出不是 PID：都是「查不到」，按在跑处理，走安全路径
        for broken in (FileNotFoundError("pgrep"), result(2, b"pgrep: invalid argument"), result(0, b"not-a-pid")):
            with self.subTest(broken=broken), mock.patch.object(pi, "IS_WIN", False), self.probe(broken) as run:
                self.assertIsNone(pi.zcode_main_pids())
                self.assertTrue(pi.client_running())
                self.assertEqual(run.call_count, 2)

    def test_missing_ps_keeps_the_pgrep_verdict(self):
        # 这台机器没有 ps：只信 pgrep——它是改动前的唯一依据，报「探测不可用」会翻成「在跑」，
        # 安装与升级就去等一个并不存在的退出
        with mock.patch.object(pi, "IS_WIN", False), self.probe(PGREP_MISS, FileNotFoundError("ps")) as run:
            self.assertEqual(pi.zcode_main_pids(), [])
            self.assertFalse(pi.client_running())
            self.assertEqual(run.call_count, 4)

    def test_ps_present_but_failing_is_a_probe_failure(self):
        # ps 在却没跑成：超时、非零退出（什么也没报，或只吐了半截）。探测故障按不可用处理——pgrep 失明时正是 ps 在兜底，
        # 把「ps 没好好答」当成「确认没有主进程」会让收尾监控直改运行中的 asar
        for broken in (PS_TIMEOUT, OSError("ps: resource busy"), result(1, ""), result(2, ""),
                       result(1, "23822 ZCode\n")):   # 被中断只吐了半截：输出不可信
            # 备足三轮：zcode_main_pids、client_running、监控脚本各探测一次
            with self.subTest(broken=broken), mock.patch.object(pi, "IS_WIN", False), \
                    self.probe(PGREP_MISS, broken, PGREP_MISS, broken, PGREP_MISS, broken) as run:
                self.assertIsNone(pi.zcode_main_pids())
                self.assertTrue(pi.client_running())
                # 监控脚本不接超时类异常：必须拿到 None，不能让异常打穿它的主循环
                with monitor_probe():
                    self.assertIsNone(monitor.zcode_pids())
                self.assertEqual(run.call_count, 6)

    def test_unexpected_probe_error_counts_as_running(self):
        # client_running 自己的兜底：探测抛了没预料到的异常，也按在跑处理
        with mock.patch.object(pi, "IS_WIN", False), mock.patch.object(pi, "zcode_main_pids", side_effect=RuntimeError("boom")):
            self.assertTrue(pi.client_running())


class PidStartsTests(unittest.TestCase):
    def test_pid_starts_follow_the_fallback_pids(self):
        # 第二跳：pgrep 看不见 → ps 兜底拿到主进程 → 再按 PID 取启动时刻（参数整串锁死，含 -p 与 PID 串）
        with mock.patch.object(pi, "IS_WIN", False), \
                mock.patch.object(pi.subprocess, "run", side_effect=[PGREP_MISS, PS_SEES_IT,
                                                                      result(0, LSTART + "7777 " + LSTART[6:])]) as run:
            starts = pi._zcode_main_pid_starts()
        self.assertEqual(sorted(starts), [7777, 23822])
        self.assertEqual(time.strftime("%a %b %d %H:%M:%S %Y", time.localtime(starts[23822])), "Mon Dec 14 09:18:34 2026")
        self.assertEqual(run.call_args_list[2].args[0], ["ps", "-o", "pid=,lstart=", "-p", "7777,23822"])

    def test_no_client_is_empty_but_probe_failure_is_none(self):
        # 调用方把 None 当「探测失败、放弃」，把 {} 当「客户端已退出」——两者不能混
        with mock.patch.object(pi, "IS_WIN", False), \
                mock.patch.object(pi.subprocess, "run", side_effect=[PGREP_MISS, result(0, NOBODY)]):
            self.assertEqual(pi._zcode_main_pid_starts(), {})
        # pgrep 自己缺席；pgrep 没命中而 ps 超时
        for outcomes in ([FileNotFoundError("pgrep")], [PGREP_MISS, PS_TIMEOUT]):
            with self.subTest(outcomes=outcomes), mock.patch.object(pi, "IS_WIN", False), \
                    mock.patch.object(pi.subprocess, "run", side_effect=outcomes):
                self.assertIsNone(pi._zcode_main_pid_starts())

    def test_silent_lstart_is_a_probe_failure(self):
        # 竞窗：探到了 PID，取启动时刻却一行都没回。那是探测失败，不能并成「客户端已退出」
        with mock.patch.object(pi, "IS_WIN", False), \
                mock.patch.object(pi.subprocess, "run", side_effect=[PGREP_MISS, PS_SEES_IT, result(0, "")]):
            self.assertIsNone(pi._zcode_main_pid_starts())


class MonitorPidsTests(unittest.TestCase):
    def test_monitor_reads_the_same_probe(self):
        # install_monitor.zcode_pids 与 client_running 同一份探测：pgrep 看不见时同样拿得到主进程
        with monitor_probe(), mock.patch.object(pi.subprocess, "run", side_effect=[PGREP_MISS, PS_SEES_IT]):
            self.assertEqual(monitor.zcode_pids(), {"23822", "7777"})
        with monitor_probe(), mock.patch.object(pi.subprocess, "run", side_effect=[FileNotFoundError("pgrep")]):
            self.assertIsNone(monitor.zcode_pids(), "探测不可用：None，调用方不拉起也不当成已退出")
        # 没有主进程：空集合——与 None 相反的一侧，调用方据此判断「客户端已退出」
        with monitor_probe(), mock.patch.object(pi.subprocess, "run", side_effect=[PGREP_MISS, result(0, NOBODY)]):
            self.assertEqual(monitor.zcode_pids(), set())


@unittest.skipIf(os.name == "nt" or not shutil.which("sh"), "需要 POSIX shell")
class RealSubprocessTests(unittest.TestCase):
    """替身之外再走一遍真实子进程：假的 pgrep 永远说「没有」，假的 ps 报进程表。参数格式与输出解析都按真的来。"""

    def test_blind_pgrep_with_ps_seeing_the_client(self):
        with tempfile.TemporaryDirectory(prefix="zusage-pids-") as tmp:
            bin_dir = Path(tmp)

            def script(name, body):
                path = bin_dir / name
                path.write_text("#!/bin/sh\n" + body, encoding="utf-8")
                path.chmod(0o755)

            table = bin_dir / "table.txt"   # 假的 ps 原样吐出这份进程表
            script("pgrep", "exit 1\n")
            script("ps", "cat '%s'\n" % table)
            table.write_text(PS_TABLE, encoding="utf-8")
            env = {"PATH": str(bin_dir) + os.pathsep + os.environ.get("PATH", "")}
            with mock.patch.object(pi, "IS_WIN", False), mock.patch.dict(os.environ, env):
                self.assertEqual(pi.zcode_main_pids(), [23822, 7777])
                self.assertTrue(pi.client_running())
                with monitor_probe():
                    self.assertEqual(monitor.zcode_pids(), {"23822", "7777"})
                table.write_text(NOBODY, encoding="utf-8")
                self.assertEqual(pi.zcode_main_pids(), [])
                self.assertFalse(pi.client_running())
            # 没有 ps：把假的 ps 拿掉，PATH 上只留假的 pgrep，沿用 pgrep 的结论（PATH 带系统目录时真 ps 会被找出来）
            bin_dir.joinpath("ps").unlink()
            with mock.patch.object(pi, "IS_WIN", False), mock.patch.dict(os.environ, {"PATH": str(bin_dir)}):
                self.assertEqual(pi.zcode_main_pids(), [], "没有 ps：沿用 pgrep 的结论")
                self.assertFalse(pi.client_running())
            # ps 在却不认这组参数：探测故障
            script("ps", "echo 'ps: invalid option' >&2; exit 2\n")
            with mock.patch.object(pi, "IS_WIN", False), mock.patch.dict(os.environ, {"PATH": str(bin_dir)}):
                self.assertIsNone(pi.zcode_main_pids())
                self.assertTrue(pi.client_running())
            # 对照：假的 pgrep 说「有」时根本不问 ps
            script("pgrep", "printf '4242\\n'\n")
            with mock.patch.object(pi, "IS_WIN", False), mock.patch.dict(os.environ, {"PATH": str(bin_dir)}):
                self.assertEqual(pi.zcode_main_pids(), [4242])


if __name__ == "__main__":
    unittest.main()
