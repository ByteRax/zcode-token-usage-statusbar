# -*- coding: utf-8 -*-
"""Hot Update 3.0 R2：带 --request-id 的部署在每一个故障点上被打断之后的崩溃矩阵（真子进程、真锁）。

每个故障点核验四件事：首次 --recover 之后落在完整的旧代或完整的新代；第二次 --recover（含干跑）无事可做；
原 requestId 重试是重放（原事务回滚了的只能干净地再提交一次，再提交就是重放）；别的 worktree 照常部署。
故障注入走运行目录里的 hot3-fault-hook.json：进程内崩溃（os._exit）、写盘失败（ENOSPC）、wait 门文件上真 SIGKILL。
撤销／停用被同样打断时，同一个 --request-id 重试不得再退一步（规格 §3.0）。
夹具沿用 tests/test_hot3.py；子进程里没有监督核替身，运行目录里放一份「监督核在运行」的证据（PID 是测试进程）。
"""
import json
import os
import signal
import subprocess
import sys
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from tests.test_hot3 import DOMAIN_GIT, PY_BASE, TS_BASE, Hot3Fixture, _write, deploy_hot, hot3, node_args  # noqa: E402

CRASH = {"kind": "crash", "code": 70}
ENOSPC = {"kind": "error", "errno": "ENOSPC"}
TAG = 101
WRITE_ORDER = ("domain-git.cjs", "turn-stats.js", "zusage.py")   # 写入顺序＝文件名排序
NEW = {"zusage.py": PY_BASE.replace(b"OMEGA = 1", ("OMEGA = %d" % TAG).encode()),
       "turn-stats.js": ("var TS = %d;\n" % TAG).encode(),
       "domain-git.cjs": DOMAIN_GIT.replace(b"cap: 60", ("cap: %d" % TAG).encode())}
OLD = {"zusage.py": PY_BASE, "turn-stats.js": TS_BASE, "domain-git.cjs": DOMAIN_GIT}

# 故障点 → 期望。after 是崩溃后状态：untouched 什么都没落盘／declared 只有请求声明／orphan 声明＋事务日志、清单不知道它／
# pending 在未决表里、没有结局／committed 日志终态已落、清单没跟上／switched 清单已切换／rolled_back 同进程已补偿。
# new 是盘上已是新字节的文件数（按写入顺序）；writes／ready／phase 是事务日志里的写入条数、就绪清单进度、最后一个阶段。
# recover 是首次 --recover 的结局（none 无事可做／rollback 接管后按前镜像回滚／commit 接管后按回执提交）；
# retry 是同一个 requestId 重试（replay 重放／fresh 干净的新事务）；cached 是结果缓存写没写成；
# kind／outcome 只对进程没有被杀的注入核对。
POINTS = {
    "reserve_before": dict(hook={"reserve:before": CRASH}, code=70, after="untouched", new=0, recover="none", retry="fresh"),
    "request_before": dict(hook={"request:before": CRASH}, code=70, after="untouched", new=0, recover="none", retry="fresh"),
    "request_after": dict(hook={"request:after": CRASH}, code=70, after="declared", new=0, recover="none", retry="fresh"),
    "txlog_before": dict(hook={"txlog:before": CRASH}, code=70, after="declared", new=0, recover="none", retry="fresh"),
    "txlog_after": dict(hook={"txlog:after": CRASH}, code=70, after="orphan", new=0, writes=0, ready=[], phase="PREPARED",
                        recover="none", retry="fresh"),
    "reserve_after": dict(hook={"reserve:after": CRASH}, code=70, after="pending", new=0, writes=0, ready=[], phase="PREPARED",
                          recover="rollback", retry="fresh"),
    "write_after": dict(hook={"write:after": CRASH}, code=70, after="pending", new=1, writes=1, ready=[], phase="PREPARED",
                        recover="rollback", retry="fresh"),
    "writes_after": dict(hook={"writes:after": CRASH}, code=70, after="pending", new=3, writes=3, ready=[], phase="PREPARED",
                         recover="rollback", retry="fresh"),
    "publish_before": dict(hook={"publish:before": CRASH}, code=70, after="pending", new=3, writes=3, ready=["PUBLISHING"],
                           phase="PREPARED", recover="rollback", retry="fresh"),
    "publish_after": dict(hook={"publish:after": CRASH}, code=70, after="pending", new=3, writes=3, ready=["PUBLISHED"],
                          phase="PREPARED", recover="rollback", retry="fresh"),
    "activate_after": dict(hook={"activate:after": CRASH}, code=70, after="pending", new=3, writes=3, ready=["PUBLISHED"],
                           phase="ACTIVATED", recover="commit", retry="replay"),
    "evidence_before": dict(hook={"evidence:before": CRASH}, code=70, after="pending", new=3, writes=3, ready=["PUBLISHED"],
                            phase="ACTIVATED", recover="commit", retry="replay"),
    "evidence_after": dict(hook={"evidence:after": CRASH}, code=70, after="pending", new=3, writes=3, ready=["PUBLISHED"],
                           phase="ACTIVATED", recover="commit", retry="replay"),
    "commit_between": dict(hook={"commit:between": CRASH}, code=70, after="committed", new=3, writes=3, ready=["PUBLISHED"],
                           phase="COMMITTED", recover="commit", retry="replay"),
    "commit_after": dict(hook={"commit:after": CRASH}, code=70, after="switched", new=3, writes=3, ready=["PUBLISHED"],
                         phase="COMMITTED", recover="none", retry="replay"),
    "request_result_before": dict(hook={"requestResult:before": CRASH}, code=70, after="switched", new=3, writes=3, ready=["PUBLISHED"],
                                  phase="COMMITTED", recover="none", retry="replay"),
    "request_result_after": dict(hook={"requestResult:after": CRASH}, code=70, after="switched", new=3, writes=3, ready=["PUBLISHED"],
                                 phase="COMMITTED", recover="none", retry="replay", cached=True),
    # 权威清单替换失败：事务日志已是终态、清单没存上（进程没有被杀，如实报失败，不报成功）
    "manifest_replace_failed": dict(hook={"commit:between": ENOSPC}, code=1, kind="failed", after="committed", new=3, writes=3,
                                    ready=["PUBLISHED"], phase="COMMITTED", recover="commit", retry="replay"),
    # 请求结果写不成：事务早已提交，结局不因此改口
    "request_result_write_failed": dict(hook={"requestResult:before": ENOSPC}, code=3, kind="pending", after="switched", new=3,
                                        writes=3, ready=["PUBLISHED"], phase="COMMITTED", recover="none", retry="replay"),
    "request_result_written_then_error": dict(hook={"requestResult:after": ENOSPC}, code=3, kind="pending", after="switched", new=3,
                                              writes=3, ready=["PUBLISHED"], phase="COMMITTED", recover="none", retry="replay",
                                              cached=True),
    # 写入阶段出错：同一个进程里按前镜像补偿，未决表当场清掉
    "write_after_enospc": dict(hook={"write:after": ENOSPC}, code=1, kind="failed", outcome="ROLLED_BACK", after="rolled_back",
                              new=0, writes=1, ready=[], phase="ABORTING", recover="none", retry="fresh"),
}

# 真 SIGKILL：停在门文件上时事务日志里应有的痕迹
PARKED = {
    "writes:after": lambda tx: len(tx["writes"]) == len(WRITE_ORDER) and "ACTIVATED" not in _phases(tx),
    "activate:after": lambda tx: _phases(tx)[-1] == "ACTIVATED" and not tx.get("outcome"),
    "commit:between": lambda tx: tx.get("outcome") == "COMMITTED",
}


def _phases(tx):
    return [row["phase"] for row in tx["phases"]]


def _alpha(value):
    return PY_BASE.replace(b"ALPHA = 1", b"ALPHA = %d" % value)


class CrashMatrixBase(Hot3Fixture):
    """三组共用的夹具与核验。a 是被打断的工作树，b 用来恢复、代表「别的任务」。"""

    def setUp(self):
        super().setUp()
        self.adopt(self.repo)
        self.a, self.b = self.wt("wt-a"), self.wt("wt-b")
        # 子进程里没有替身：放一份「监督核在运行」的证据（PID 是本测试进程），业务域发布那一步就会真的走到
        _write(self.run, ".main-gen/evidence.json", json.dumps({
            "schema": 1, "abi": 1, "runtimeInstanceId": "inst-sub", "identity": {"pid": os.getpid(), "startedAt": 1},
            "state": "ACTIVE", "groups": {g: {"state": "ACTIVE", "generation": 1,
                                              "files": [{"name": "domain-%s.cjs" % g, "sha256": ""}]}
                                          for g in ("git",)}}).encode("utf-8"))

    def cli_json(self, wt, argv, fault=None):
        path = self.base / "report.json"
        path.unlink(missing_ok=True)
        code, out = self.cli(wt, *argv, "--report-json", str(path), fault=fault)
        return code, (json.loads(path.read_text(encoding="utf-8")) if path.is_file() else None), out

    def tx_rows(self):
        store = hot3.Store(self.run)
        return [store.read_tx(p.stem) for p in sorted((store.root / "tx").glob("*.json"))]

    def request_rows(self):
        root = self.run / ".main-gen" / "hot3" / "requests"
        return [json.loads(p.read_text(encoding="utf-8")) for p in sorted(root.glob("*.json"))]

    def durable(self):
        """必须一字不差的持久状态：权威清单、事务日志、请求记录、修订与候选、就绪清单、运行目录顶层文件。"""
        root = self.run / ".main-gen" / "hot3"
        rows = {str(p.relative_to(self.run)): p.read_bytes()
                for folder in ("tx", "requests", "revs", "candidates")
                for p in sorted((root / folder).rglob("*")) if p.is_file()}
        rows["store.json"] = (root / "store.json").read_bytes()
        ready = self.run / ".main-gen" / "ready"
        if ready.is_dir():
            rows.update({str(p.relative_to(self.run)): p.read_bytes() for p in sorted(ready.glob("*.json"))})
        return rows, {p.name: p.read_bytes() for p in sorted(self.run.iterdir()) if p.is_file()}

    def _whole(self, where):
        """权威清单可解析、没有未决事务、每个文件等于活动组合、活动向量与依赖合法、可达对象齐全；返回清单。"""
        manifest = hot3.Store(self.run).load()   # 损坏会在这里抛
        where = where + "："
        self.assertEqual(manifest["pending"], [], where + "没有未决事务")
        composition, store = manifest["composition"], hot3.Store(self.run)
        kept = manifest.get("kept") or {}
        for name, entry in composition["files"].items():
            disk = hot3.disk_digest(self.run / name)
            if entry.get("deleted"):
                self.assertIn(disk, (None, manifest["baseline"]["files"].get(name, {}).get("sha"), kept.get(name)),
                              where + "被任务删除的 %s 留在盘上的必须是基线或留盘表认可的那一版" % name)
            else:
                self.assertEqual(disk, entry.get("sha"), where + "%s 的磁盘字节不等于活动组合" % name)
        for task_id, rev in composition["tasks"].items():
            row = manifest["tasks"].get(task_id) or {}
            self.assertEqual((row.get("state"), row.get("rev")), ("active", rev),
                             where + "组合里的 %s 必须是活动的、修订一致" % task_id[:8])
            for dep, want in (store.read_rev(task_id, rev).get("depends") or {}).items():
                self.assertEqual(composition["tasks"].get(dep), want,
                                 where + "%s 依赖的 %s 正是它要的那个修订" % (task_id[:8], dep[:8]))
        for task_id, row in manifest["tasks"].items():
            if row.get("state") == "active" and row.get("rev"):
                self.assertIn(task_id, composition["tasks"], where + "活动任务 %s 的贡献不能丢" % task_id[:8])
            elif row.get("state") != "active":
                self.assertNotIn(task_id, composition["tasks"], where + "已停用的 %s 不该在组合里" % task_id[:8])
        for sha in hot3.object_refs(manifest):
            self.assertTrue(store.has(sha), where + "活动对象 %s 必须可达" % sha[:12])
        return manifest

    def _verify_ok(self, where):
        """只读复核：可达对象齐全、磁盘投影等于活动组合（夹具的证据不带在用摘要，业务域一项如实待验证）。"""
        code, report, out = self.cli_json(self.b, ["--verify"])
        self.assertIn(report["outcome"], ("PASS", "UNVERIFIED"), where + "：" + out)
        recovery = report["recovery"]
        self.assertEqual((recovery["problems"], recovery["drift"], recovery["pending"]), ([], [], []), where + "：" + out)

    def _recomposable(self, manifest):
        """独立重新组合（只读冻结对象）的结果与当前运行内容一致。"""
        store = hot3.Store(self.run)
        revs = {t: store.read_rev(t, r) for t, r in manifest["composition"]["tasks"].items()}
        outcome = hot3.compose(store, deploy_hot, manifest["baseline"], hot3.ordered_revs(revs, deploy_hot, self.repo), tool_dir=self.repo,
                               registry={}, runtime_dir=None, check_syntax=False)
        self.assertTrue(outcome["ok"], outcome)
        self.assertEqual(outcome["composition"]["contentDigest"], manifest["composition"]["contentDigest"],
                         "独立重新组合的结果与当前运行内容一致")

    def _disk_is(self, expected, where):
        for name, data in expected.items():
            self.assertEqual((self.run / name).read_bytes(), data, where + "：" + name + " 的磁盘字节不对")

    def _recover_is_noop(self, first, where):
        """第二次恢复：干跑与真跑都无事可做，持久状态与第一次恢复之后一字不差。"""
        for argv in (["--recover", "--dry-run"], ["--recover", "--reason", "re-2"]):
            code, report, out = self.cli_json(self.b, argv)
            self.assertEqual((code, report["outcome"], report["recovery"]), (0, "ACTIVE", {"txs": [], "pending": []}), out)
        self.assertEqual(self.durable(), first,
                         where + "：第二次恢复之后 generation／head／运行文件与第一次恢复之后一字不差")

    def _assert_replay(self, wt, argv, tx_id, where, settles=False):
        """同一个 requestId 再提交：只能是重放（返回原事务号）。持久状态里只允许这个请求自己的记录落定——结果缓存没人
       写过、也没被恢复补过时（清单已切换、执行者在写缓存之前被杀，恢复无事可做），第一次重放按事务日志重建原始结果并
       补写进自己的记录（之后它的事务日志才按常规保留期走）；settles=False 的重放读缓存，什么都不写（恢复补过的缓存照实
       报 rebuilt，同样什么都不写）。自己的记录之外一字不变。"""
        before, before_top = self.durable()
        code, report, out = self.cli_json(wt, argv)
        self.assertTrue(report["replayed"], out)
        self.assertEqual((report["request"]["txId"], report["tx"]["txId"]), (tx_id, tx_id), out)
        after, after_top = self.durable()
        changed = sorted(k for k in set(before) | set(after) if before.get(k) != after.get(k))
        own = str((self.run / ".main-gen" / "hot3" / "requests").relative_to(self.run)) + os.sep   # 键是 str(Path)：分隔符随平台
        self.assertTrue(all(k.startswith(own) for k in changed), where + "：重放不改自己的记录以外的任何持久状态：" + str(changed))
        self.assertEqual(len(changed), 1 if settles else 0,
                         where + "：" + ("恢复后的第一次重放把自己的记录落定" if settles else "读缓存的重放什么都不写"))
        self.assertEqual(after_top, before_top, where + "：运行目录文件一字不差")
        return report

    def _other_task_deploys(self, where):
        """后续不同任务部署：另一个 worktree 部署自己的文件照常成功。"""
        _write(self.b, "turn-stats.js", b"var TS = 7;\n")
        code, report, out = self.cli_json(self.b, ["--reason", "after", "--request-id", "after-b", "--files", "turn-stats.js"])
        self.assertEqual((code, report["replayed"], report["task"]["taskId"]), (3, False, self.task_id(self.b)), out)
        self.assertEqual((self.run / "turn-stats.js").read_bytes(), b"var TS = 7;\n", where)
        after = self._whole(where + "：另一个 worktree 部署之后")
        self._verify_ok("另一个 worktree 部署之后")
        self._recomposable(after)
        return after


class DeployMatrix(CrashMatrixBase):
    """部署崩溃矩阵的流程：os._exit／ENOSPC 与真 SIGKILL 两组共用（本身没有用例）。"""

    def _deploy(self, rid):
        return ["--reason", "crash", "--request-id", rid, "--files", *WRITE_ORDER]

    def _after_break(self, point, gen0, head0, old_manifest, where):
        """按故障点核对「崩溃后状态」；返回这一笔事务的日志（还没落到事务日志的返回 None）。"""
        label = where + " 崩溃后："
        manifest = hot3.Store(self.run).load()   # 任何故障点都不能把权威清单写坏
        txs, requests = self.tx_rows(), self.request_rows()
        after, tx = point["after"], None
        if after == "untouched":
            self.assertEqual((txs, requests), ([], []), label + "请求声明、事务日志都还没落盘")
        elif after == "declared":
            self.assertEqual(txs, [], label + "请求声明落了、事务日志还没有")
            self.assertEqual([(r["requestId"], r["state"]) for r in requests], [(self.rid, "RESERVED")], label)
            self.assertRegex(requests[0]["txId"], r"tx-[0-9a-f]{24}", label + "声明里记着打算用的那个事务号")
        else:
            self.assertEqual((len(txs), len(requests)), (1, 1), label + "事务日志与请求声明各一份")
            tx, request = txs[0], requests[0]
            self.assertEqual((tx.get("requestId"), request["requestId"], request["txId"]), (self.rid, self.rid, tx["txId"]),
                             label + "请求声明绑定的就是这一笔事务")
            self.assertEqual(request.get("result") is not None, point.get("cached", False), label + "结果缓存写没写成")
        if after in ("untouched", "declared", "orphan"):
            self.assertEqual((manifest["generation"], manifest.get("head"), manifest["pending"]), (gen0, head0, []),
                             label + "权威清单还停在旧代、未决表里没有它")
            self.assertEqual((self.run / ".main-gen" / "hot3" / "store.json").read_bytes(), old_manifest,
                             label + "权威清单一个字节没动")
        elif after in ("pending", "committed"):
            self.assertEqual((manifest["generation"], manifest.get("head"), manifest["pending"]), (gen0, head0, [tx["txId"]]),
                             label + "权威清单还停在旧代、未决表里挂着它")
            self.assertEqual(tx.get("outcome"), "COMMITTED" if after == "committed" else None, label + "事务日志的结局不对")
        elif after == "switched":
            self.assertEqual((manifest["generation"], manifest["head"], manifest["pending"]), (gen0 + 1, tx["txId"], []),
                             label + "权威清单已经切到新代")
            self.assertEqual(tx.get("outcome"), "COMMITTED", label + "事务日志的结局不对")
        else:
            self.assertEqual((manifest["generation"], manifest.get("head"), manifest["pending"]), (gen0, head0, []),
                             label + "同进程补偿完：未决表已清、代次没变")
            self.assertEqual(tx.get("outcome"), "ROLLED_BACK", label + "事务按前镜像回滚")
        if tx is not None:
            self.assertEqual([w["name"] for w in tx["writes"]], list(WRITE_ORDER[:point["writes"]]), label + "记进日志的写入")
            self.assertTrue(all(w["state"] == "ok" for w in tx["writes"]), label + "记进日志的写入都是成功的")
            self.assertEqual([r["result"] for r in tx["ready"]], point["ready"], label + "就绪清单发到哪一步")
            self.assertEqual(_phases(tx)[-1], point["phase"], label + "事务日志停在哪一步")
        self._disk_is({name: NEW[name] if index < point["new"] else OLD[name] for index, name in enumerate(WRITE_ORDER)}, label)
        return tx

    def _tx_outcome(self, tx_id):
        return hot3.Store(self.run).read_tx(tx_id).get("outcome")

    def _matrix(self, name, breaker=None):
        """四项核验：首次恢复、第二次恢复、原请求重试、后续不同任务部署。breaker 给了就改用它打断（真 SIGKILL）。"""
        point = POINTS[name]
        step = next(iter(point["hook"]))
        where = "%s（%s）" % (name, step)
        self.rid = "rid-" + name.replace("_", "-")
        for file in WRITE_ORDER:
            _write(self.a, file, NEW[file])
        before = self._whole("打断之前")
        gen0, head0, trusted0 = before["generation"], before.get("head"), len(before.get("trusted") or [])
        old_manifest = (self.run / ".main-gen" / "hot3" / "store.json").read_bytes()
        if breaker is None:
            code, report, out = self.cli_json(self.a, self._deploy(self.rid), fault=point["hook"])
            self.assertEqual(code, point["code"], out)
            if "kind" in point:
                self.assertEqual(report["kind"], point["kind"], out)
            if "outcome" in point:
                self.assertEqual(report["outcome"], point["outcome"], out)
        else:
            breaker(step)
        tx = self._after_break(point, gen0, head0, old_manifest, where)
        tx_id = tx["txId"] if tx else None
        committed = point["recover"] == "commit" or point["after"] == "switched"
        # ① 首次恢复
        code, report, out = self.cli_json(self.b, ["--recover", "--reason", "re-1"])
        rows, left = report["recovery"]["txs"], report["recovery"]["pending"]
        action = point["recover"]
        if action == "none":
            self.assertEqual((code, rows, left), (0, [], []), out)
        elif action == "rollback":
            self.assertEqual((code, report["outcome"]), (1, "ROLLED_BACK"), out)
            self.assertEqual((rows, left), ([{"tx": tx_id, "action": "takeover", "outcome": "ROLLED_BACK"}], []), out)
        else:
            self.assertEqual((code, report["outcome"], left), (0, "ACTIVE", []), out)
            self.assertEqual(rows, [{"tx": tx_id, "action": "finish" if point["after"] == "committed" else "takeover",
                                     "outcome": "COMMITTED"}], out)
        manifest = self._whole("首次恢复之后")
        self.assertEqual((manifest["generation"], manifest.get("head")),
                         (gen0 + (1 if committed else 0), tx_id if committed else head0),
                         where + "：结局落在完整的旧代或完整的新代")
        self._disk_is(NEW if committed else OLD, "首次恢复之后")
        self.assertEqual(len(manifest.get("trusted") or []), trusted0 + (1 if committed else 0),
                         where + "：可信栈只收下真正换下的那一代")
        if tx_id is not None:   # 孤儿日志不在未决表里：没人动它，永远停在 PREPARED
            final_outcome = "COMMITTED" if committed else (None if point["after"] == "orphan" else "ROLLED_BACK")
            self.assertEqual(self._tx_outcome(tx_id), final_outcome, where + "：原事务的结局")
        self._verify_ok("首次恢复之后")
        self._recomposable(manifest)
        # ② 第二次恢复
        self._recover_is_noop(self.durable(), where)
        # ③ 原请求重试
        after_recovery = self.durable()
        code, report, out = self.cli_json(self.a, self._deploy(self.rid))
        self.assertEqual(code, 3, out)   # 夹具没有取证通道：已落盘待验证
        if point["retry"] == "replay":
            self.assertTrue(report["replayed"], out)
            self.assertEqual((report["request"]["txId"], report["tx"]["txId"]), (tx_id, tx_id),
                             where + "：重放返回的是第一次的事务号")
            # 结果缓存写成的读缓存、什么都不写；没写成的按事务日志重建。恢复把事务推进到「已提交」时（接管提交，或终态已落
            # 只差清单补齐）会按日志把缓存补上并标成「恢复时重建的」：之后的重放照实报 rebuilt，但不再改写任何持久状态。
            # 都没赶上——清单已切换、执行者在写缓存之前被杀，恢复无事可做——才由第一次重放按日志重建并补写
            rebuilt = not point.get("cached", False)
            self.assertEqual(report["request"]["rebuilt"], rebuilt, out)
            # 只有没人补过缓存的重放会改一样东西：这个请求自己的记录（重建的结果补写进去）。其余重放连它也不改。除此之外
            # 权威清单、事务日志、修订、候选、就绪清单、运行目录文件必须一字不差
            settled, top = self.durable()
            before, before_top = after_recovery
            changed = sorted(k for k in set(settled) | set(before) if settled.get(k) != before.get(k))
            own = str((self.run / ".main-gen" / "hot3" / "requests").relative_to(self.run)) + os.sep   # 键是 str(Path)：分隔符随平台
            self.assertTrue(all(k.startswith(own) for k in changed), where + "：原请求重试是重放，除自己的请求记录外没有又提交或改写：" + str(changed))
            self.assertEqual(len(changed), 1 if rebuilt and point["recover"] == "none" else 0,
                             where + "：只有没人补过缓存的重放把自己的记录落定（其余什么都不写）")
            self.assertEqual(top, before_top, where + "：运行目录文件一字不差")
            head = tx_id
        else:
            self.assertFalse(report["replayed"], out)
            head = report["tx"]["txId"]
            self.assertNotEqual(head, tx_id, where + "：上一次没有留下成果，重试是一次干净的新事务")
            self.assertEqual(report["request"]["txId"], head, out)
            manifest = self._whole("原请求重试之后")
            self.assertEqual((manifest["generation"], manifest.get("head")), (gen0 + 1, head), where + "：重试恰好建一代")
            self._disk_is(NEW, "原请求重试之后")
            self._verify_ok("原请求重试之后")
            if tx_id is not None:
                self.assertEqual(self._tx_outcome(tx_id), final_outcome, where + "：被打断的那一笔没有被改写")
        self._assert_replay(self.a, self._deploy(self.rid), head, where + "（再提交一次只能还是重放）")
        self.assertEqual(self._whole("再提交一次之后").get("head"), head, where)
        # ④ 后续不同任务部署
        self._follow_up(gen0, trusted0, where)

    def _follow_up(self, gen0, trusted0, where):
        """后续不同任务部署：另一个 worktree 部署自己的文件（与 A 不同的块）照常成功；先前的请求记录与事务日志没有被
        改写；可信栈恰好收下被换下的两代。"""
        _write(self.b, "zusage.py", _alpha(7))
        before_b, records = self._whole("后续部署之前"), self.durable()[0]
        code, report, out = self.cli_json(self.b, ["--reason", "after", "--request-id", "after-b", "--files", "zusage.py"])
        self.assertEqual((code, report["replayed"], report["task"]["taskId"]), (3, False, self.task_id(self.b)), out)
        after = self._whole("后续部署之后")
        self.assertEqual(after["generation"], before_b["generation"] + 1, where + "：后续部署照常建代")
        data = (self.run / "zusage.py").read_bytes()
        self.assertIn(b"ALPHA = 7", data, where + "：B 的贡献在运行目录里")
        self.assertIn(("OMEGA = %d" % TAG).encode(), data, where + "：A 的贡献照旧在")
        self._verify_ok("后续部署之后")
        self._recomposable(after)
        trusted = after.get("trusted") or []
        self.assertEqual((len(trusted), [row["generation"] for row in trusted[-2:]]), (trusted0 + 2, [gen0, gen0 + 1]),
                         where + "：A、B 各生效一次，被换下的两代各进可信栈一次，不多不少")
        rows = self.durable()[0]
        for key, blob in records.items():
            if key != "store.json":
                self.assertEqual(rows.get(key), blob, where + "：后续部署不改写先前的 " + key)


class Hot3R2CrashMatrixTests(DeployMatrix):
    """带 --request-id 的部署在每个故障点上被 os._exit／ENOSPC 打断。"""

    def test_crash_at_reserve_before_leaves_nothing_to_recover(self):
        self._matrix("reserve_before")

    def test_crash_at_request_before_leaves_nothing_to_recover(self):
        self._matrix("request_before")

    def test_crash_at_request_after_leaves_only_the_request_declaration(self):
        self._matrix("request_after")

    def test_crash_at_txlog_before_leaves_only_the_request_declaration(self):
        self._matrix("txlog_before")

    def test_crash_at_txlog_after_leaves_an_orphan_tx_log(self):
        self._matrix("txlog_after")

    def test_crash_at_reserve_after_is_rolled_back_by_recovery(self):
        self._matrix("reserve_after")

    def test_crash_at_write_after_is_rolled_back_by_recovery(self):
        self._matrix("write_after")

    def test_crash_at_writes_after_is_rolled_back_by_recovery(self):
        self._matrix("writes_after")

    def test_crash_at_publish_before_is_rolled_back_by_recovery(self):
        self._matrix("publish_before")

    def test_crash_at_publish_after_is_rolled_back_by_recovery(self):
        self._matrix("publish_after")

    def test_crash_at_evidence_before_is_committed_by_recovery(self):
        self._matrix("evidence_before")

    def test_crash_at_evidence_after_is_committed_by_recovery(self):
        self._matrix("evidence_after")

    def test_crash_at_commit_between_is_finished_by_recovery(self):
        self._matrix("commit_between")

    def test_crash_at_commit_after_needs_no_recovery_and_replays(self):
        self._matrix("commit_after")

    def test_crash_at_request_result_before_replays_from_the_tx_log(self):
        self._matrix("request_result_before")

    def test_crash_at_request_result_after_replays_from_the_cache(self):
        self._matrix("request_result_after")

    def test_enospc_at_commit_between_manifest_replace_fails_then_recovers(self):
        self._matrix("manifest_replace_failed")

    def test_enospc_at_request_result_before_result_cache_missing_replays(self):
        self._matrix("request_result_write_failed")

    def test_enospc_at_request_result_after_result_cache_written_replays(self):
        self._matrix("request_result_written_then_error")

    def test_enospc_at_write_after_compensates_in_place_then_retries_cleanly(self):
        self._matrix("write_after_enospc")

    def test_rollback_path_then_commit_break_on_the_clean_retry_commits_once(self):
        """未决表清理的两条路连起来：第一次尝试在写入阶段出错、同一个进程里按前镜像补偿（未决表当场清掉）；同一个
        requestId 的干净重试又在 COMMITTED 日志写入之后被杀（清理只落在事务日志里、清单没跟上）。恢复只补上重试那一次
        提交，回滚掉的那笔不被改写，原请求再提交是重放。"""
        self.rid = "rid-two-roads"
        for file in WRITE_ORDER:
            _write(self.a, file, NEW[file])
        before = self._whole("打断之前")
        gen0, head0, trusted0 = before["generation"], before.get("head"), len(before.get("trusted") or [])
        old_manifest = (self.run / ".main-gen" / "hot3" / "store.json").read_bytes()
        code, report, out = self.cli_json(self.a, self._deploy(self.rid), fault={"write:after": ENOSPC})
        self.assertEqual((code, report["outcome"]), (1, "ROLLED_BACK"), out)
        rolled = self._after_break(POINTS["write_after_enospc"], gen0, head0, old_manifest, "第一次尝试")
        self._recover_is_noop(self.durable(), "同进程补偿之后")
        code, out = self.cli(self.a, *self._deploy(self.rid), fault={"commit:between": CRASH})
        self.assertEqual(code, 70, out)
        txs = self.tx_rows()
        fresh = [tx for tx in txs if tx.get("outcome") == "COMMITTED"]
        self.assertEqual((len(txs), len(fresh)), (2, 1), "一笔回滚、一笔已提交，没有第三笔")
        self.assertEqual(self._tx_outcome(rolled["txId"]), "ROLLED_BACK", "回滚掉的那笔没有被改写")
        request = self.request_rows()[0]
        self.assertEqual((request["requestId"], request["txId"]), (self.rid, fresh[0]["txId"]), "请求声明已换成重试的那一笔")
        manifest = self.store()
        self.assertEqual((manifest["generation"], manifest["pending"]), (gen0, [fresh[0]["txId"]]), "清理只落在事务日志里")
        code, report, out = self.cli_json(self.b, ["--recover", "--reason", "re-1"])
        self.assertEqual(report["recovery"], {"txs": [{"tx": fresh[0]["txId"], "action": "finish", "outcome": "COMMITTED"}],
                                              "pending": []}, out)
        manifest = self._whole("首次恢复之后")
        self.assertEqual((manifest["generation"], manifest["head"]), (gen0 + 1, fresh[0]["txId"]), "重试那一次恰好提交一回")
        self._disk_is(NEW, "首次恢复之后")
        self._verify_ok("首次恢复之后")
        self._recomposable(manifest)
        self._recover_is_noop(self.durable(), "两条路")
        for _ in (1, 2):   # 恢复补齐提交时顺手补上了结果缓存：两次重放都读缓存，什么都不写
            self._assert_replay(self.a, self._deploy(self.rid), fresh[0]["txId"], "两条路")
        self._follow_up(gen0, trusted0, "两条路")

    def test_a_rebuilt_replay_reports_the_revision_that_is_still_in_effect(self):
        """事务已提交、请求结果还没写：重放按事务日志重建原始结果。重建的结果与写成了缓存的结果一致——
        带这一次生效的修订号，「此刻仍在生效」如实为真。（写作时它是产品缺陷 D-01：revision 为空、stillActive 为假；已修）
        清单已切换、恢复无事可做，结果缓存没人补：第一次重放走的就是重建这一条路。"""
        self.rid = "rid-rebuilt"
        for file in WRITE_ORDER:
            _write(self.a, file, NEW[file])
        code, out = self.cli(self.a, *self._deploy(self.rid), fault={"requestResult:before": CRASH})
        self.assertEqual(code, 70, out)
        self.assertIsNone(self.request_rows()[0].get("result"), "结果缓存确实没写")
        active = self._whole("崩溃之后")["tasks"][self.task_id(self.a)]["rev"]
        code, report, out = self.cli_json(self.a, self._deploy(self.rid))
        self.assertTrue(report["replayed"] and report["request"]["rebuilt"], out)
        with self.subTest("重建的结果带修订号"):
            self.assertEqual(report["revision"], active, out)
        with self.subTest("修订此刻仍在活动：stillActive 如实为真"):
            self.assertTrue(report["request"]["stillActive"], out)
        # 对照：结果缓存写成了的重放报得对——错的只是按日志重建这一条路
        _write(self.a, "zusage.py", NEW["zusage.py"].replace(b"OMEGA = 101", b"OMEGA = 102"))
        argv = ["--reason", "crash", "--request-id", "rid-cached", "--files", "zusage.py"]
        code, report, out = self.cli_json(self.a, argv, fault={"requestResult:after": ENOSPC})
        self.assertEqual((code, report["kind"]), (3, "pending"), out)
        active = self._whole("结果缓存写成之后")["tasks"][self.task_id(self.a)]["rev"]
        code, report, out = self.cli_json(self.a, argv)
        with self.subTest("对照：缓存写成了的重放带修订号、stillActive 为真"):
            self.assertEqual((report["replayed"], report["revision"], report["request"]["stillActive"]), (True, active, True), out)


class Hot3R2CrashSigkillTests(DeployMatrix):
    """用 wait 钩子把子进程停在故障点上，确认它确实停住之后 SIGKILL：由操作系统直接收回进程。"""

    def _wait_parked(self, proc, step):
        store = hot3.Store(self.run)
        deadline = time.monotonic() + 45
        while time.monotonic() < deadline:
            self.assertIsNone(proc.poll(), "子进程没有停在 %s 上就退出了" % step)
            for path in sorted((store.root / "tx").glob("*.json")):
                try:
                    tx = store.read_tx(path.stem)
                except hot3.Hot3Error:
                    continue   # 日志写了一半：下一轮再读
                if tx and tx.get("requestId") == self.rid and PARKED[step](tx):
                    return path
            time.sleep(0.05)
        self.fail("子进程 45 秒内没有停到 %s 上" % step)

    def _kill_at(self, step):
        """停在 step：等到事务日志里出现这一步的痕迹，再确认它停住超过 1 秒（门文件没有出现、日志不再变、进程还在），
        然后 SIGKILL 并回收子进程。"""
        gate, hook = self.run / "hot3-fault-gate", self.run / "hot3-fault-hook.json"
        hook.write_text(json.dumps({step: {"kind": "wait", "file": gate.name, "timeout": 60}}), encoding="utf-8")
        proc = subprocess.Popen(
            [sys.executable, "-B", str(self.a / "scripts" / "deploy_hot.py"), "--runtime", str(self.run), "--wait", "0",
             *node_args(), *self._deploy(self.rid), "--report-json", str(self.base / "report.json")],   # --node：只有宿主 ZCode.exe 的机器（每日巡检 2026-12-31）
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, encoding="utf-8", errors="replace",
            env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1"), creationflags=deploy_hot._NO_WINDOW)
        try:
            log = self._wait_parked(proc, step)
            parked = log.read_bytes()
            time.sleep(1.0)
            self.assertIsNone(proc.poll(), "子进程在门文件出现之前就走了：没有真的停在 %s 上" % step)
            self.assertEqual(log.read_bytes(), parked, "停住之后事务日志不该再变")
            self.assertFalse(gate.exists(), "门文件不该出现")
            proc.kill()
            out = proc.communicate(timeout=30)[0]
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.communicate(timeout=30)
            hook.unlink(missing_ok=True)
        if os.name == "posix":
            self.assertEqual(proc.returncode, -signal.SIGKILL, out)
        else:
            self.assertNotEqual(proc.returncode, 0, out)

    def test_sigkill_at_writes_after_is_rolled_back_by_recovery(self):
        self._matrix("writes_after", breaker=self._kill_at)

    def test_sigkill_at_activate_after_is_committed_by_recovery(self):
        self._matrix("activate_after", breaker=self._kill_at)

    def test_sigkill_at_commit_between_is_finished_by_recovery(self):
        self._matrix("commit_between", breaker=self._kill_at)


class Hot3R2CrashVectorTests(CrashMatrixBase):
    """撤销／停用带 --request-id 被打断：同一个 --request-id 重试不得再退一步（规格 §3.0）。"""

    def _ladder(self):
        revs = []
        for value in (10, 20, 30):
            _write(self.a, "zusage.py", _alpha(value))
            code, report, out = self.run_json(self.a, ["--reason", "a%d" % value, "--files", "zusage.py"])
            self.assertEqual(code, 3, out)
            revs.append(report["revision"])
        return revs

    def _tx_of(self, request_id):
        rows = [tx for tx in self.tx_rows() if tx.get("requestId") == request_id]
        self.assertEqual(len(rows), 1, "这个请求只有一笔事务日志")
        return rows[0]

    def _vector_checks(self, argv, step, rev_after, data_after, state_after, label):
        """撤销／停用在 step 被杀之后的四项核验；返回全部做完之后的清单。"""
        task = self.task_id(self.a)
        before = self._whole(label + "：打断之前")
        code, out = self.cli(self.a, *argv, fault={step: CRASH})
        self.assertEqual(code, 70, out)
        tx = self._tx_of(argv[argv.index("--request-id") + 1])
        manifest = self.store()
        switched = step == "commit:after"
        self.assertEqual(_phases(tx)[-1], "COMMITTED" if step != "evidence:after" else "ACTIVATED", label + "：事务日志停在这一步")
        if switched:
            self.assertEqual((manifest["generation"], manifest["head"], manifest["pending"]),
                             (before["generation"] + 1, tx["txId"], []), label + "：清单已经切换")
        else:
            self.assertEqual((manifest["generation"], manifest["pending"]), (before["generation"], [tx["txId"]]),
                             label + "：清单没跟上，事务留在未决")
            self.assertEqual(manifest["tasks"][task]["rev"], before["tasks"][task]["rev"], label + "：清单里的任务还没动")
            self.assertEqual(tx.get("outcome"), "COMMITTED" if step == "commit:between" else None, label + "：日志的结局")
        self._disk_is({"zusage.py": data_after}, label + "：盘上已经是这一次操作之后的字节")
        # ① 首次恢复
        code, report, out = self.cli_json(self.b, ["--recover", "--reason", "re-1"])
        recovery = report["recovery"]
        if switched:
            self.assertEqual((code, recovery), (0, {"txs": [], "pending": []}), out)
        else:
            self.assertEqual((code, recovery["pending"]), (0, []), out)
            self.assertEqual(recovery["txs"], [{"tx": tx["txId"], "action": "finish" if step == "commit:between" else "takeover",
                                                "outcome": "COMMITTED"}], out)
        manifest = self._whole(label + "：首次恢复之后")
        self.assertEqual((manifest["generation"], manifest["head"]), (before["generation"] + 1, tx["txId"]),
                         label + "：这一步恰好生效一次")
        self.assertEqual((manifest["tasks"][task]["rev"], manifest["tasks"][task]["state"]), (rev_after, state_after), label)
        self._disk_is({"zusage.py": data_after}, label + "：首次恢复之后")
        self._verify_ok(label + "：首次恢复之后")
        self._recomposable(manifest)
        # ② 第二次恢复
        self._recover_is_noop(self.durable(), label)
        # ③ 原请求重试：提交两次都是重放。清单已切换的那一步恢复无事可做、没人补结果缓存：第一次重放按日志重建并落定；
        # 其余各步恢复补齐提交时已经补上了缓存，两次都读缓存
        for first in (True, False):
            self._assert_replay(self.a, argv, tx["txId"], label, settles=first and switched)
        manifest = self._whole(label + "：重试之后")
        self.assertEqual((manifest["generation"], manifest["head"], manifest["tasks"][task]["rev"], manifest["tasks"][task]["state"]),
                         (before["generation"] + 1, tx["txId"], rev_after, state_after), label + "：同一个 requestId 重试没有再退一步")
        self._disk_is({"zusage.py": data_after}, label + "：重试之后")
        # ④ 后续不同任务部署
        after = self._other_task_deploys(label)
        self.assertEqual((after["tasks"][task]["rev"], after["tasks"][task]["state"]), (rev_after, state_after),
                         label + "：别的任务部署不牵动它")
        return after

    def _rollback_crash(self, step):
        """A1=10、A2=20、A3=30；撤销 A（A3→A2）在 step 被杀：恢复让这一步撤销恰好生效一次，同一个 requestId 重试是重放、
        停在 A2；换一个 requestId 才再退一步到 A1。"""
        revs, task = self._ladder(), self.task_id(self.a)
        self._vector_checks(["--rollback", "--reason", "rb", "--request-id", "r1"], step, revs[1], _alpha(20), "active", "撤销")
        code, report, out = self.run_json(self.a, ["--rollback", "--reason", "rb-again", "--request-id", "r2"])
        self.assertEqual((code, report["replayed"]), (3, False), out)
        self.assertIn(b"ALPHA = 10", (self.run / "zusage.py").read_bytes(), "新的 requestId 才再退一步：到 A1")
        self.assertEqual(self.store()["tasks"][task]["rev"], revs[0])

    def _suspend_crash(self, step):
        """停用 A（A3 生效中）在 step 被杀：恢复让停用恰好生效一次，同一个 requestId 重试是重放、任务仍是停用；
        换一个 requestId 恢复才把贡献带回来。"""
        revs, task = self._ladder(), self.task_id(self.a)
        self._vector_checks(["--suspend", "--reason", "stop", "--request-id", "s1"], step, revs[2], PY_BASE, "suspended", "停用")
        code, report, out = self.run_json(self.a, ["--resume", "--reason", "back", "--request-id", "r2"])
        self.assertEqual((code, report["replayed"]), (3, False), out)
        self.assertEqual(((self.run / "zusage.py").read_bytes(), self.store()["tasks"][task]["state"]), (_alpha(30), "active"),
                         "新的 requestId 恢复：带回的是被停用的那一版 A3")

    def test_rollback_interrupted_at_evidence_after_retries_as_a_replay(self):
        self._rollback_crash("evidence:after")

    def test_rollback_interrupted_at_commit_between_is_finished_then_replays(self):
        self._rollback_crash("commit:between")

    def test_rollback_interrupted_at_commit_after_retries_as_a_replay(self):
        self._rollback_crash("commit:after")

    def test_suspend_interrupted_at_evidence_after_retries_as_a_replay(self):
        self._suspend_crash("evidence:after")

    def test_suspend_interrupted_at_commit_after_retries_as_a_replay(self):
        self._suspend_crash("commit:after")


if __name__ == "__main__":
    unittest.main()
