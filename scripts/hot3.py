#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""RaxBox 全面热更新 3.0：组合存储与事务协调（scripts/hot3.py，deploy_hot.py 的私有模块）。

旧部署把 Git 工作目录当发布内容：同伴工作树的字节靠回读它的活树拼出来，来源账只记最终字节的归属，撤销只能
回到备份。本模块把「发布什么」变成可重放的冻结对象：每个任务（工作树）冻结一份相对自己分叉点的增量，目标运行
目录的组合恒等于「基线 ＋ 有序任务向量」的纯函数，发布、撤销、停用都只是改向量再重组——不回读任何同伴活树。

存储全部落在运行目录 .main-gen/hot3/ 下（沿用 .main-gen，扩展其版本化私有子目录）：
  objects/<aa>/<sha256>      内容寻址对象：文件字节、分片字节。只读（0o444）、禁硬链接、读时复核摘要
  store.json                 唯一权威活动清单：基线、活动组合、任务登记、代次、未决事务、各组 epoch 高水位
  revs/<task>/<rev>.json     任务修订（不可变）：分叉点、逐单元增删改、依赖、构建指纹
  tx/<tx>.json               事务日志：阶段、所有者与 fencing token、读集、前后镜像、回执
  requests/<requestKey>.json 请求声明与结果缓存：同一请求重复提交返回同一结果（requestKey 见 request_key）
其它索引都能由 store.json 与已提交日志重建。写入一律同卷临时文件 → fsync → 原子替换 → 目录 fsync；读取只认
可信根内的常规文件，符号链接／重解析点／越界／摘要不符一律拒绝执行。凭据、真实配置、用户数据库与会话正文不进
对象与日志（只存可部署代码文件的字节）。

发布协议（specs/hot-update-3.md 是协议的单一真相，冲突时先改规格再改代码）：
  1. 无锁冻结（前后两次枚举摘要一致才认）→ 无锁组合与验证（固定可信 builder 重建、转换验证、语法、闭包、整组）
  2. 锁内（先目标部署锁，再 runtime 同步锁）重读代次／任务向量／读集／未决事务；过期则解锁重算，只让一拍就再去抢锁、次数有上限；
     依赖旧状态的操作（撤销、停用、恢复、紧急回退）在这里按不可变的操作意图逐个核对受影响的任务；
     带 requestId 的请求在这里认出「已经提交过」就带着原始结果返回。持久预留事务号与各组 epoch（高水位 +1，
     不依赖时钟），记 PREPARED；请求声明先于事务日志落盘，二者在动盘之前绑定
  3. 写入与发布在锁内（逐文件原子替换、备份、业务域整组就绪清单）；解锁后等健康检查——禁止锁内等编译、网络、CDP
  4. 再加锁复核后 COMMITTED：权威清单一次切换；失败 ABORTING → 按前镜像补偿 → ROLLED_BACK，或 RECOVERY_REQUIRED
崩溃重入按事务日志与权威指针幂等恢复；所有者进程不在才允许接管（租约只留痕），过期进程的 fence 再也提交不了。
重放一个请求只认事务日志与权威清单：结果缓存写丢了按日志重建，重试永不把已提交的请求再执行一次。
"""
import calendar
import contextlib
import difflib
import errno
import hashlib
import inspect
import json
import os
import re
import secrets
import stat
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE.parent) not in sys.path:
    sys.path.insert(0, str(HERE.parent))
from runtime_lock import (FileLockBusy, _REPLACE_ATTEMPTS, _REPLACE_WAIT_S, _discard_tmp, _gen_epoch,   # noqa: E402
                          _replace_retrying, _unlink_retrying,
                          bounded_mkstemp, canonical_path, file_lock, fsync_dir as _fsync_dir, process_alive,
                          read_gen_evidence)

SCHEMA = "hot3/1"
RESULT_SCHEMA = "hot3-result/1"
REQUEST_SCHEMA = "hot3-request/1"
ABI = 1
LEASE_S = 240            # 未决事务日志里记的所有者租约（秒）：接管只看所有者进程在不在，不看它。它只作留痕，
                         # 另加一个用处——孤儿事务日志（没有结局、不在未决表里）的回收宽限期以它为下限
RETRY_LIMIT = 4          # 锁外的组合撞上「对象缺失」后的有界重算
RESTART_PAUSE_S = 0.01   # 被别人的提交顶掉之后、重算之前的停顿：错开同时被顶掉的一群，不至于一起再去抢锁
RESTART_LIMIT = 128      # 等锁期间别的发布提交了、按新基线重算的次数上限。每一次重算都对应别人的一次提交：同时发过来的
                         # 一群里最多被顶 N-1 次（二十路并发是 19 次），上限给得比任何合理的群都大；真的一直被顶（别的树在
                         # 连续发布）才到得了这里，如实报 STALE
PY_COLD_WAIT_S = 2.0     # 改了 Python 而部署前没有常驻进程时，等新进程报加载摘要的最长时间
PY_WAIT_CAP_S = 6.0      # 有常驻进程时等「它被换掉」的最长时间：主进程按修改时刻轮询（5 秒）加进程启动。等不到就是待验证，
                         # 再等下去不会有新证据；常驻进程集合是全机器的（别的运行目录的常驻进程换不掉）
SNAPSHOT_TRIES = 3       # 冻结快照「前后两次枚举摘要一致」的尝试次数
MAX_OBJECT_BYTES = 32 * 1024 * 1024
MAX_RECORD_BYTES = 4 * 1024 * 1024
HISTORY_KEEP = 64                 # 每个任务的激活历史条数上限（回滚据此一步一步往回走）
TX_KEEP = 200                    # 事务日志保留：终态事务日志只留最近这么多份（head 与未决的永不在内），回收时清
TX_PRUNE_SLACK = 32              # 提交时顺手裁事务日志的余量：超过 TX_KEEP + 这么多份才裁（摊薄读全部日志的代价）
GC_PLAN = "gc-plan.json"          # 回收计划：候选对象与各自第一次被判为不可达的时刻（宽限期从那一刻起算）
DEFAULT_GC_GRACE_S = 600          # 宽限期：进计划满这么久、锁内复核仍是垃圾才删（给无锁组合中的写者留足时间）
MIN_GC_GRACE_S = 30
DEFAULT_CAP_MB = 2048             # 对象存储保留上限（可配，写进权威清单 limits.objectStoreBytes）：超限先回收，仍超则拒绝新写
AMBIGUOUS_REPLAY_CAP = 24         # 顺序歧义：与依赖一致的先后不超过这么多种就全部重放（4 个互不依赖的任务恰好 24 种）；再多就在这么多次重放内按对交换
WATCH_INTERVAL_S = 0.5            # --watch：轮询本树已登记输入的间隔
WATCH_QUIET_S = 0.4               # --watch：连续两次输入指纹相同且静默满这么久才算一批
WATCH_RETRY_S = 2.0               # --watch：一批因部署锁被占（PENDING_TX）没发出去时，隔这么久原样重试
ROLLBACK_CONFIRM_S = 5.0          # 失败补偿重新发布回滚清单后，等监督核结论的最多秒数（有界；等不到如实报「待确认」）
RETRYABLE_RESTORE = ("locked", "readonly", "error", "syntax", "unverified")   # 还原没写成、但盘上字节都对得上：可重试，不落终态
REQUEST_KEEP = 300                 # 请求记录保留完整结果的份数（按提交时刻留最近的）；更早的压成索引
REQUEST_INDEX_KEEP = 20000         # 请求索引（身份、事务号、指纹、结局）的份数上限与保留天数：
REQUEST_INDEX_KEEP_DAYS = 365      #   完整结果回收后，历史上的撤销／停用请求照样认得出来，不会被再执行一次
ACTIVATED_SUFFIX = ".activated"    # 修订生效标记：<修订>.json 旁的 <修订>.activated（提交时先于清单落盘）
SWEEP_GRACE_S = 60                 # 提交后随手收走时，刚被复用（修改时刻在此之内）的旧对象不收
_FORK_ORDER = {}                   # (分叉点 a, 分叉点 b) → a 是不是 b 的祖先：祖先关系不会变，进程内记一次就够
TRANSIENT_RECEIPTS = ("DEFERRED_BUSY", "WAITING_FILES", "VALIDATING", "PREPARED", "DRAINING", "SWITCHING", "VERIFYING", "ROLLING_BACK")
TASK_STATES = ("active", "suspended", "orphan", "legacy")
TX_TERMINAL = ("COMMITTED", "ROLLED_BACK", "RECOVERY_REQUIRED")
NO_WINDOW = 0x08000000 if os.name == "nt" else 0   # CREATE_NO_WINDOW
UUID_FILE = "zusage-task-uuid"   # 任务 UUID 持久在 worktree 私有 gitdir 里（不进版本库、随 git worktree move 走）
DOMAIN_FAILED = ("REJECTED", "ROLLED_BACK", "ROLLBACK_FAILED", "DEGRADED", "FAILED", "ABORTED")
DOMAIN_RESTART = ("DISABLED", "RESTART_REQUIRED")   # 热更关闭／引导层未重启：文件留待重启装配，不算失败、不回滚

_SHA_RE = re.compile(r"[0-9a-f]{64}")
_TASK_RE = re.compile(r"[0-9a-f]{32}")
_REV_RE = re.compile(r"r[0-9a-f]{16}")
_TX_RE = re.compile(r"tx-[0-9a-f]{24}")
_REQUEST_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}")
_DEVICE_NAME_RE = re.compile(r"(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$")   # Windows 的保留设备名：当文件名会解析到设备


def _valid_request_id(value):
    """--request-id 的合法形状：字母、数字、. _ -，不长于 64；另外不能是 Windows 的保留设备名（NUL、CON 之类）——
    旧版按请求号给记录文件命名，这个名字在 Windows 上落到设备而不是文件，读出来的是误导人的「不是常规文件」。"""
    return bool(_REQUEST_RE.fullmatch(value or "")) and not _DEVICE_NAME_RE.fullmatch(value)
_READY_RE = re.compile(r"[0-9]+-[0-9a-f]{8,64}\.json")
_NAME_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*\.(?:cjs|js|py)")
_UNIT_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._/-]*")
_GROUP_RE = re.compile(r"[a-z][a-z0-9-]*")
_ACTION_RE = re.compile(r"""\b\.action\s*===?\s*["']([A-Za-z0-9][A-Za-z0-9._-]*)["']""")   # 插件请求的动作名（内核与业务域的 IPC 入口；接收变量名不限）
_DOMAIN_EXPORT_RE = re.compile(r"""module\.exports\s*=\s*\{\s*id\s*:\s*["']([A-Za-z0-9][A-Za-z0-9._-]*)["']\s*,\s*abi\s*:\s*(\d+)""")
_SUPERVISOR_ABI_RE = re.compile(r"^const ABI\s*=\s*(\d+)\s*;", re.M)

# 结局码：稳定区分 已生效／等效／离线／待验证／已替代 与各类阻断、失败、需恢复
OUTCOME_KIND = {
    "ACTIVE": "ok", "EQUIVALENT": "ok", "STAGED_OFFLINE": "pending", "UNVERIFIED": "pending",
    "SUPERSEDED": "pending", "NO_CHANGE": "ok", "PASS": "ok",
    "CONFLICT": "blocked", "BLOCKED_DEPENDENCY": "blocked", "NO_PREVIOUS": "blocked",
    "STALE": "blocked", "EXTERNAL_WRITE": "blocked", "PROTECTED": "blocked", "NOT_ADOPTED": "blocked",
    "UNREGISTERED": "blocked", "DUPLICATE_UUID": "blocked", "TARGET_MOVED": "blocked", "SNAPSHOT_UNSTABLE": "blocked",
    "VERIFICATION_FAILED": "blocked", "PENDING_TX": "blocked", "COLD": "blocked", "RESTART_REQUIRED": "pending",
    "UNVERIFIABLE_PRODUCT": "blocked", "STORE_FULL": "blocked", "FORK_MOVED": "blocked",
    "ROLLED_BACK": "failed", "REJECTED": "failed", "RECOVERY_REQUIRED": "failed", "CORRUPT": "failed",
    "ABORTED": "failed",
    "REQUEST_ID_CONFLICT": "blocked", "IN_PROGRESS": "blocked", "REQUEST_UNKNOWN": "blocked",
    "TAKEN_OVER": "pending",
}
_ADVICE = {
    "CONFLICT": "运行目录保持上一代；先在本树合并对方任务的改动（或在对方树里合并本树改动）再发布。",
    "BLOCKED_DEPENDENCY": "依赖方的修订不会被自动降级；要一起回退请显式加 --with-dependents（联合事务）。",
    "NO_PREVIOUS": "该任务没有可回退的历史修订；要移除它的贡献用 --suspend。",
    "STALE": "任务的活动修订已不是 --expect-revision 指定的那个：先跑 --status 看当前修订，再决定是否重发。",
    "EXTERNAL_WRITE": "运行目录里的字节不属于任何已知写方：先跑 --status 看 drift；确认来源后 --accept-drift --files <文件> --reason <原因> 封存，或把它还原成活动组合。",
    "PENDING_TX": "上一个事务还没到终态：等它结束，或跑 --recover 按日志把它推进到终态。",
    "RECOVERY_REQUIRED": "事务日志与磁盘现状对不上，没有自动改写：按 --status 给出的事务号与文件清单人工核对后 --recover。",
    "SNAPSHOT_UNSTABLE": "冻结期间工作树仍在变化：等编辑器／构建写完再发布，或用 --files 点名一个稳定批次。",
    "DUPLICATE_UUID": "这个工作树的私有 gitdir 里已有别的任务在用同一个 UUID（克隆或复制了工作树）：在本树执行 "
                      "rm \"$(git rev-parse --absolute-git-dir)/zusage-task-uuid\" 后重试，它会注册成新任务。",
    "NOT_ADOPTED": "这个运行目录还没有活动层：确认要用组合协议时执行 --migrate --reason <原因>（先 --dry-run 看 shadow 盘点）。",
    "COLD": "冷文件只能随完全重启生效，不在热部署范围；走可信同步并重启。",
    "IPC_DUPLICATE": "静态契约冲突——文本合得下去、运行合不了：两个任务各自引入了同一个插件请求动作名。在其中一个树里把动作名改掉"
                     "（或把两处处理并成一处）再发布；运行目录保持上一代。",
    "ABI_MISMATCH": "静态契约冲突——域导出的 abi 与将装配它的监督核不符，装配时必被拒。按监督核的 abi 改回，或等带新监督核的"
                    "版本完全重启后再发布；运行目录保持上一代。",
    "ID_MISMATCH": "域导出的 id 与文件名对不上：监督核按文件名所在的组装配它。把导出的 id 改回与文件名一致；运行目录保持上一代。",
    "RESOURCE_EXCLUSIVE": "静态契约冲突——多个域文件导出同一个 id（资源独占）。每个 id 只能有一个域文件；运行目录保持上一代。",
    "CONTRACT_UNREADABLE": "读不出业务域的导出头（module.exports = { id, abi, … }）：候选没有落盘。按既有写法补全导出再发布。",
    "FORK_MOVED": "工作树的分叉点变了（rebase、合入主干或上游已摘取部分改动），而上一版贡献里有内容无法证明运行目录已经有了："
                  "本任务的贡献保持现状、没有写入。要把它退掉请显式 --rollback／--suspend；要按新分叉点重发，请从当前基线提交"
                  "重新拉工作树、只带上还没进上游的那部分。",
    "ORDER_AMBIGUOUS": "同层任务谁先谁后组合出来的内容不同：在后发布的那棵树用 --depends <先发布的任务> 声明先后再发布"
                      "（自己的分叉点里已经带着对方改动的，更要声明）；运行目录保持上一代。",
    "STORE_FULL": "对象存储超过了保留上限、回收后仍然超限：先 --gc 看计划、满宽限期后 --gc --gc-apply；"
                  "或用 --gc --gc-cap-mb 调高上限。这次没有写入任何文件。",
    "PROTECTED": "运行目录里这些文件是符号链接（指向别处的文件）：协议不写穿链接、也不替换链接。要让它们可部署，"
                 "先把链接换成真实文件（或取消部署这些文件）。",
    "UNVERIFIABLE_PRODUCT": "这个转换产物在运行目录里是整体封存的遗留字节（或外部改写），拿不出分片原文，合并结果过不了转换验证、"
                            "不能写盘：先用可信同步把运行目录的这个文件对齐到某个提交的构建，再发布；运行目录没有被动过。",
    "REQUEST_ID_CONFLICT": "这个 --request-id 已经用不同的参数提交过：重放只认参数完全相同的请求。要重发原来的请求就还原"
                           "参数（点名文件、--to、--expect-revision、--with-dependents、--depends）；这是一次不同的操作就换一个 "
                           "--request-id。",
    "IN_PROGRESS": "同一个 --request-id 的事务正在执行（所有者进程还在）：等它结束；带 --wait N 可以在这里等它到终态后直接拿回结果。",
    "REQUEST_UNKNOWN": "这个 --request-id 的原事务已过保留期、结果记录也没有了：无法确认原操作是否发生过，不重复执行可能危险"
                       "的操作。确认运行目录现状后换一个 --request-id 重试。",
    "TAKEN_OVER": "这次的事务已由别的会话接管推进（本执行者被判定不在，fence 已换）：运行目录落在哪一代以 --status 里这笔事务的记录为准，--verify 可核对运行内容。",
}


class Hot3Error(Exception):
    """协议内可预期的结局。code 机器可读，detail 带双方与冲突单元，advice 是人可执行的修复建议。"""

    def __init__(self, code, message, detail=None, advice=None):
        super().__init__(message)
        self.code = code if code in OUTCOME_KIND else "ABORTED"
        self.detail = detail or {}
        self.advice = advice or _ADVICE.get(code)

    def as_result(self, **extra):
        return result(self.code, str(self), detail=self.detail, advice=self.advice, **extra)


class _Restart(Exception):
    """锁内读集校验发现代次或磁盘现状变了：解锁重算（有界）。"""


class _Replayed(Exception):
    """锁内认出这个请求已经提交过：带着原始结果直接返回，不再执行（也不重新解析目标与前置条件）。"""

    def __init__(self, result_row):
        super().__init__("request replayed")
        self.result = result_row


class _Finished(Exception):
    """重算途中就有了结论（例如按最新清单看，分叉点移动的判定返回 FORK_MOVED）：带着那个结果直接返回。"""

    def __init__(self, result_row):
        super().__init__("finished while recomputing")
        self.result = result_row


def result(outcome, message, **extra):
    """稳定形状的结果对象：旧字段（schema_version／files／domains／failed／blocked／exit_code）由 cli() 补齐成
    旧报告形状；新字段一律用这里的键，缺项留空而不是消失。"""
    row = {"schema_version": RESULT_SCHEMA, "outcome": outcome, "kind": OUTCOME_KIND.get(outcome, "failed"),
           "message": message, "advice": None, "detail": None, "base": None, "task": None, "revision": None,
           "composition": None, "tx": None, "evidence": None, "conflicts": [], "timings": {}, "recovery": None,
           "cold": [], "replayed": False, "request": None}
    for key, value in extra.items():
        if key not in row:
            raise ValueError("unknown result field: " + key)
        row[key] = value
    return row


def _since_activation(tx):
    """从开始动盘（事务记下 activatedAt 的那一刻，在写第一个文件之前）到此刻的毫秒数：取证第一次看到强证据时记一笔，
    是「落盘到生效」的上界——里面混着取证自己的等待（别的通道的回执、取证子进程的启动、轮询的间隔），不是真实延迟。"""
    since = tx.get("activatedAt")
    return int((time.time() - since) * 1000) if since else None


def _activation_latency(tx, recorded):
    """「开始动盘 → 真实生效」的毫秒数与口径。recorded 是通道自己记下的生效时刻（epoch 毫秒：渲染端新代建成、常驻进程写出
    ready、监督核写出回执）——有它就是直测值（recorded）；没有（旧浮层、旧常驻内核）或明显不对（早于动盘、晚于取证看到的
    时刻）就退回取证上界（observed）。"""
    observed = _since_activation(tx)
    since = tx.get("activatedAt")
    if observed is None or not _is_int(recorded):
        return observed, "observed"
    value = recorded - int(since * 1000)
    if value < 0 or value > observed + 5:
        return observed, "observed"
    return value, "recorded"


def _recorded_seconds(value):
    """通道记的 epoch 秒（ready 记录的 at）换成毫秒整数；不是数字返回 None。"""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return _ms(value)


def _latency_note(row):
    """证据行末尾的「动盘后多久生效」：直测值与取证上界分开说。"""
    ms = row.get("withinMs") if isinstance(row, dict) else None
    if not _is_int(ms):
        return ""
    return "，动盘后 %dms 生效" % ms if row.get("withinMsBasis") == "recorded" else "，动盘 %dms 后取证看到已生效（上界）" % ms


def _ms(seconds):
    return int(round(seconds * 1000))


# ---------- 规范编码与摘要 ----------
def canonical(obj):
    """规范编码：键排序、无空白、UTF-8；不含路径、时钟、随机数——由调用方保证放进来的只有内容身份。"""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def content_digest(obj):
    return hashlib.sha256(canonical(obj).encode("utf-8")).hexdigest()


def bytes_digest(data):
    return hashlib.sha256(data or b"").hexdigest()


def disk_digest(path):
    try:
        with open(path, "rb") as handle:
            digest = hashlib.sha256()
            while True:
                chunk = handle.read(1 << 20)
                if not chunk:
                    break
                digest.update(chunk)
        return digest.hexdigest()
    except OSError:
        return None


def _publish_new_file(tmp, path):
    """让 tmp 成为 path，且只在 path 此前不存在时成功：名字出现的那一刻内容就已完整（硬链接原子发布）。
    不支持硬链接的文件系统退回普通替换，先查一次存在性。返回是否由本次创建。"""
    try:
        os.link(tmp, path)
        return True
    except OSError as exc:
        if exc.errno == errno.EEXIST:
            return False
        if os.name != "nt" and exc.errno not in (errno.EPERM, errno.EMLINK, errno.ENOSYS, errno.EXDEV):
            raise
    if path.exists():
        return False
    _replace_retrying(tmp, path)
    return True


def write_bytes_atomic(path, data, mode=0o600):
    """同卷临时文件 → fsync → 原子替换 → 目录 fsync。盘满／占用按 OSError 上抛，不留半截文件。"""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = bounded_mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "wb") as handle:
            fd = None
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(tmp, mode)
        _replace_retrying(tmp, path)
    finally:
        if fd is not None:
            os.close(fd)
        _discard_tmp(tmp)
    _fsync_dir(path.parent)


FAULT_ENV = "ZU_HOT3_FAULT_HOOKS"   # 故障钩子的总开关：只有测试进程会设它。没设的时候运行目录里就算有钩子文件也不生效
FAULT_WAIT_MAX_S = 300               # wait 钩子最多停多久（秒）：停住时可能正持有部署锁，不能没有上限


def fault(step, when, runtime_dir):
    """故障钩子（只用于临时测试根）：测试进程设了环境变量 FAULT_ENV，且运行目录里有 hot3-fault-hook.json 并登记了
    step:when 时触发。两道都要：真实运行目录里被人放了同名文件，部署不会因此退出、停住或报盘满。
    缺省（crash）直接以给定退出码退出进程；wait 停住直到 <运行目录>/<file> 出现（或超时，缺省 60 秒、至多
    FAULT_WAIT_MAX_S）——给多进程测试做确定性的先后交错，不靠 sleep 碰运气；其它 kind 抛 OSError（盘满、占用之类的写盘失败）。"""
    if runtime_dir is None or os.environ.get(FAULT_ENV) != "1":
        return   # 不对着运行目录的组合（只读重算、干跑）：没有运行目录可放钩子；不是测试进程：钩子一律不生效
    marker = Path(runtime_dir) / "hot3-fault-hook.json"
    try:
        if not marker.is_file():
            return
        hooks = json.loads(marker.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return
    spec = hooks.get(step + ":" + when) if isinstance(hooks, dict) else None
    if not spec:
        return
    kind = spec.get("kind", "crash") if isinstance(spec, dict) else "crash"
    if kind == "crash":
        os._exit(int(spec.get("code", 70)) if isinstance(spec, dict) else 70)
    if kind == "wait":
        gate = Path(runtime_dir) / str(spec.get("file") or "hot3-fault-gate")
        deadline = time.monotonic() + min(float(spec.get("timeout") or 60), FAULT_WAIT_MAX_S)
        while not gate.exists() and time.monotonic() < deadline:
            time.sleep(0.02)
        return
    raise OSError(errno.__dict__.get(spec.get("errno", "ENOSPC"), errno.ENOSPC) if isinstance(spec, dict) else errno.ENOSPC,
                  "hot3 fault injected: " + step + ":" + when)


def _git(repo, *args, timeout=30):
    try:
        proc = subprocess.run(["git", "-C", os.fspath(repo), *args], capture_output=True, timeout=timeout,
                              creationflags=NO_WINDOW)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return proc.stdout if proc.returncode == 0 else None


def _refresh_or_none(path):
    """刷新修改时刻，返回文件是否还在：不在（刚被回收收走）或改不了时间戳都返回 False，调用方据此重写。"""
    try:
        os.utime(str(path), None)
        return os.path.lexists(str(path))
    except OSError:
        return False


def pending_revisions(store, manifest, strict=True):
    """未决事务引用的修订（向量变更里的目标与上一个、组合向量）。strict 时未决事务的日志读不出就抛 CORRUPT（证明不了
    就不删）；不 strict 时跳过读不出的（--verify 自己会把缺日志报成问题）。"""
    out = set()

    def want(task_id, rev):
        if task_id and rev:
            out.add((task_id, rev))
    rows = retained_tx_rows(store, manifest) if strict \
        else (store.read_tx(tx_id) or {} for tx_id in manifest.get("pending") or [])
    for tx in rows:
        for task_id, change in (tx.get("vectorChange") or {}).items():
            want(task_id, change.get("rev"))
            want(task_id, change.get("previous"))
        for task_id, rev in ((tx.get("composition") or {}).get("tasks") or {}).items():
            want(task_id, rev)
    return out


COLLECTED_SUFFIX = ".collected"


def truncate_history(history):
    """激活历史有界。截断时永远留下最老的一条：它是「这个任务最早生效到哪」的唯一凭据，丢了之后点名回到最老一版再撤销会往前跳。"""
    if len(history) > HISTORY_KEEP:
        return [history[0], *history[1:][-(HISTORY_KEEP - 1):]]
    return history


def manifest_revisions(manifest):
    """权威清单引用的全部修订（任务行、组合向量、可信栈、上一良好组合）：(任务号, 修订号) 的集合。"""
    out = set()

    def want(task_id, rev):
        if task_id and rev:
            out.add((task_id, rev))
    for task_id, row in manifest["tasks"].items():
        for key in ("rev", "previous", "candidate"):
            want(task_id, row.get(key))
        for item in row.get("history") or []:
            want(task_id, item.get("rev") if isinstance(item, dict) else None)
    for task_id, rev in manifest["composition"]["tasks"].items():
        want(task_id, rev)
    for entry in manifest.get("trusted") or []:
        for task_id, rev in (entry.get("tasks") or {}).items():
            want(task_id, rev)
    good = manifest.get("previousGood") or {}
    for task_id, rev in (good.get("tasks") or {}).items():
        want(task_id, rev)
    return out


def _retire_file(path, grace, now):
    """收走一个「已满宽限期」的协议文件，不与正在复用它的人相撞：先挪到旁边，再看一眼修改时刻——挪之前刚被人刷新过
    （重新冻结复用了同一个修订）就挪回去。直接删的话，「判它没用」到「删」之间被复用的文件就没了。返回 True＝已收走。
    收走之后目录做一次 fsync：断电后不会出现「修订文件没了、引用它的候选还在」。"""
    tomb = path.with_name(path.name + COLLECTED_SUFFIX)
    try:
        os.rename(str(path), str(tomb))
    except OSError:
        return False
    try:
        if now - tomb.stat().st_mtime < grace:
            try:
                os.rename(str(tomb), str(path))   # 期间被复用：放回去
                return False
            except OSError:
                pass                                # 原位已经被重新写了一份（内容相同）：留着那份，收走这一份
        os.unlink(str(tomb))
        return True
    except OSError:
        return False
    finally:
        _fsync_dir(path.parent)


def _settled_object_stat(path, st):
    """对象的 lstat，等到它只剩一个链接为止。别的进程正在发布同一个对象时，从名字出现到它的临时链接被摘掉之间
    链接数是 2——那不是「被硬链接」，等一下就好，否则两棵树同时冻结出同样的字节时后到者会误报损坏。
    等满仍是多个链接、而多出来的那个是同目录里崩溃写者留下的临时文件（同一个 inode，也就是同一份字节）：
    摘掉它。别处来的硬链接不动，由调用方按损坏形态处理。对象没了返回 None。"""
    deadline = time.monotonic() + 2.0
    while st is not None and st.st_nlink != 1:
        if time.monotonic() >= deadline:
            if not _drop_crashed_tmp(path, st):
                break
            try:
                st = os.lstat(str(path))
            except OSError:
                return None
            break
        time.sleep(0.005)
        try:
            st = os.lstat(str(path))
        except OSError:
            return None
    return st


def _drop_crashed_tmp(path, st):
    try:
        with os.scandir(str(path.parent)) as entries:   # 找到就 return：扫描器要随 with 关掉，不漏目录句柄
            for entry in entries:
                if not entry.name.endswith(".tmp"):
                    continue
                try:
                    # Windows 上 DirEntry.stat() 的 st_dev／st_ino／st_nlink 恒为 0（目录项数据里没有文件身份），
                    # 比对永远不相等：崩溃写者留下的临时链接摘不掉，字节完好的对象会被判成 CORRUPT（每日巡检
                    # 2026-12-31 WDA-501 实证）。os.lstat 在各平台都取真实身份；这条路径只在等满仍有多个链接时才走。
                    other = os.lstat(entry.path)
                    if (other.st_dev, other.st_ino) == (st.st_dev, st.st_ino):
                        if os.name != "nt":
                            os.unlink(entry.path)
                            return True
                        # Windows：只读位是 inode 级的，临时链接与对象共享——不清掉只读位删不掉（PermissionError
                        # WinError 5，2026-12-31 实测）。摘掉链接后把对象自己的只读位补回去（对象发布后只读）
                        try:
                            os.chmod(entry.path, 0o644)
                        except OSError:
                            continue
                        try:
                            os.unlink(entry.path)
                        finally:
                            try:
                                os.chmod(str(path), 0o444)
                            except OSError:
                                pass
                        return True
                except OSError:
                    continue
    except OSError:
        pass
    return False


# ---------- 存储 ----------
class Store:
    """运行目录 .main-gen/hot3 下的组合存储。memory 非 None 时是干跑用的内存覆盖层：读穿透到磁盘，写只落内存。"""

    def __init__(self, runtime_dir, memory=None):
        self.runtime = Path(os.path.abspath(os.fspath(runtime_dir)))
        self.root = self.runtime / ".main-gen" / "hot3"
        self._mem = memory

    @property
    def volatile(self):
        return self._mem is not None

    @property
    def manifest_path(self):
        return self.root / "store.json"

    def object_path(self, sha):
        return self.root / "objects" / sha[:2] / sha

    def rev_path(self, task_id, rev):
        return self.root / "revs" / task_id / (rev + ".json")

    def tx_path(self, tx_id):
        return self.root / "tx" / (tx_id + ".json")

    def request_path(self, request_id):
        """请求记录的路径：新协议下传 requestKey（64 位十六进制）；旧版记录直接用 requestId 命名，读旧记录时也走这里。"""
        return self.root / "requests" / (request_id + ".json")

    def read_request(self, key):
        """请求声明（含结果缓存）；没有、或这个名字下不是本协议的记录（旧版 requestId 恰好同名的文件）返回 None。
        内容损坏照常抛 CORRUPT：证明不了这个请求执行过没有，就不重复执行。"""
        if not _SHA_RE.fullmatch(key or ""):
            raise Hot3Error("CORRUPT", "请求键不合法", {"key": str(key)[:80]})
        row = self.read_json(self.request_path(key))
        return row if isinstance(row, dict) and row.get("schema") == REQUEST_SCHEMA and row.get("requestKey") == key else None

    def claim_request(self, key, record):
        """原子创建请求声明：声明在事务日志之前、动盘之前落下，把请求身份与事务号绑定。已存在返回 False。"""
        path = self.request_path(key)
        data = (canonical(record) + "\n").encode("utf-8")
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = bounded_mkstemp(prefix="request.", suffix=".tmp", dir=str(path.parent))
        try:
            with os.fdopen(fd, "wb") as handle:
                fd = None
                handle.write(data)
                handle.flush()
                os.fsync(handle.fileno())
            created = _publish_new_file(tmp, path)
        finally:
            if fd is not None:
                os.close(fd)
            _discard_tmp(tmp)
        _fsync_dir(path.parent)
        return created

    def write_request(self, record):
        self.write_json(self.request_path(record["requestKey"]), record)

    def candidate_path(self, task_id):
        return self.root / "candidates" / (task_id + ".json")

    def read_candidate(self, task_id):
        """任务最近一次冻结的候选（latestCandidate）：只是线索，不是承诺——以修订清单与权威清单为准。"""
        if not _TASK_RE.fullmatch(task_id or ""):
            return None
        try:
            row = self.read_json(self.candidate_path(task_id))
        except Hot3Error:
            return None
        if not isinstance(row, dict) or not _REV_RE.fullmatch(row.get("rev") or "") \
                or self.read_json(self.rev_path(task_id, row["rev"])) is None:
            return None
        return row

    def _read_regular(self, path):
        """只读可信根内的常规文件：拒绝符号链接／重解析点／目录／越界。读不到返回 None。
        Windows 上另一个进程可能正在 os.replace 这个文件：写侧有 _replace_retrying 重试，读侧同样会撞上瞬时的
        共享冲突（lstat／open 报 PermissionError；读完 lstat 后文件被收走则报 FileNotFoundError）——稍等重试，
        等满仍读不到才按原样处理。文件不在不重试（可选文件常缺席，重试只会白等）。POSIX 的 rename 不影响并发
        读者，仍只试一次、语义不变（每日巡检 2026-12-31 WDA-544）。"""
        path = Path(path)
        attempts = _REPLACE_ATTEMPTS if os.name == "nt" else 1
        st = None
        for attempt in range(attempts):
            try:
                st = os.lstat(str(path))
                break
            except FileNotFoundError:
                return None
            except OSError:
                if attempt == attempts - 1:
                    return None
                time.sleep(_REPLACE_WAIT_S)
        if st is None:
            return None
        if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
            raise Hot3Error("CORRUPT", "协议文件不是常规文件：" + path.name, {"path": path.name})
        if os.name == "nt" and st.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise Hot3Error("CORRUPT", "协议文件是重解析点：" + path.name, {"path": path.name})
        real = os.path.realpath(str(path))
        root = os.path.realpath(str(self.root))
        if real != root and not real.startswith(root + os.sep):
            raise Hot3Error("CORRUPT", "协议文件越出可信根：" + path.name, {"path": path.name})
        if st.st_size > MAX_OBJECT_BYTES:
            raise Hot3Error("CORRUPT", "协议文件超过大小上限：" + path.name, {"path": path.name})
        for attempt in range(attempts):
            try:
                return path.read_bytes()
            except (PermissionError, FileNotFoundError):
                if attempt == attempts - 1:
                    raise
                time.sleep(_REPLACE_WAIT_S)

    # ---- 内容寻址对象
    def _verified(self, sha):
        """本进程在这个对象库里复核过摘要的那份字节（只作比对基准：每次读仍然从盘上读出来逐字节比，不拿它代替读盘）。"""
        return _OBJECT_CACHE.get((str(self.root), sha))

    def _remember(self, sha, data):
        global _OBJECT_CACHE_BYTES
        if self._mem is not None or len(data) > _OBJECT_CACHE_LIMIT:
            return
        key = (str(self.root), sha)
        if key not in _OBJECT_CACHE:
            _OBJECT_CACHE_BYTES += len(data)
            _OBJECT_CACHE[key] = data
            if _OBJECT_CACHE_BYTES > _OBJECT_CACHE_LIMIT:   # 有界：超了整批清掉（下一次读盘重新算摘要）
                _OBJECT_CACHE.clear()
                _OBJECT_CACHE_BYTES = 0

    def put(self, data):
        if not isinstance(data, (bytes, bytearray)):
            raise ValueError("object payload must be bytes")
        data = bytes(data)
        if len(data) > MAX_OBJECT_BYTES:
            raise Hot3Error("ABORTED", "对象超过大小上限")
        sha = bytes_digest(data)
        if self._mem is not None:
            self._mem.setdefault("objects", {})[sha] = data
            return sha
        path = self.object_path(sha)
        try:
            st = os.lstat(str(path))
        except OSError:
            st = None
        if st is not None:
            st = _settled_object_stat(path, st)
            # 同名对象已存在：内容寻址下必须逐字节相同。不同即损坏，拒绝执行也绝不覆盖（修复靠人工删掉坏对象后重放）
            verified = self._verified(sha)
            if st is not None and stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and st.st_size == len(data) \
                    and (self._read_regular(path) == verified if verified is not None else disk_digest(path) == sha):
                # 盘上这一份与复核过摘要的字节逐字节相同（本进程没验过的才算摘要）：每次都读盘比对，不信任修改时刻。
                # 刚被复用：刷新修改时刻，回收与提交后的收走据此知道这个旧对象此刻有人在用。冻结者不取部署锁，锁内的
                # 回收在「已存在」与刷新之间就把它收走了的话，这里刷新不到——当成不存在，往下新建
                if _refresh_or_none(path):
                    self._remember(sha, data)
                    return sha
            elif os.path.lexists(str(path)):
                raise Hot3Error("CORRUPT", "对象已存在但内容与名字不符（被改动或损坏）：" + sha[:12], {"sha": sha})
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = bounded_mkstemp(prefix=sha[:16] + ".", suffix=".tmp", dir=str(path.parent))
        try:
            with os.fdopen(fd, "wb") as handle:
                fd = None
                handle.write(data)
                handle.flush()
                os.fsync(handle.fileno())
                if hasattr(os, "fchmod"):
                    os.fchmod(handle.fileno(), 0o444)   # 对象只读：禁止经任何路径改写已发布的字节
            os.chmod(tmp, 0o444)
            try:
                os.link(tmp, path)   # 硬链接原子发布：已存在即 EEXIST，绝不截断别人的对象
            except OSError as exc:
                if exc.errno != errno.EEXIST:
                    if os.name == "nt" or exc.errno in (errno.EPERM, errno.EMLINK, errno.ENOSYS, errno.EXDEV):
                        _replace_retrying(tmp, path)   # 不支持硬链接的文件系统：内容寻址下替换与链接等价
                    else:
                        raise
        finally:
            if fd is not None:
                os.close(fd)
            _discard_tmp(tmp)
            _fsync_dir(path.parent)
        self._remember(sha, data)
        return sha

    def get(self, sha):
        if not _SHA_RE.fullmatch(sha or ""):
            raise Hot3Error("CORRUPT", "对象名不合法", {"sha": str(sha)[:80]})
        if self._mem is not None:
            data = self._mem.get("objects", {}).get(sha)
            if data is not None:
                return data
        verified = self._verified(sha)
        path = self.object_path(sha)
        try:
            st = os.lstat(str(path))
        except OSError:
            raise Hot3Error("CORRUPT", "对象缺失", {"sha": sha})
        if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
            raise Hot3Error("CORRUPT", "对象不是单链接常规文件（符号链接／重解析点／被硬链接）", {"sha": sha})
        st = _settled_object_stat(path, st)
        if st is None or st.st_nlink != 1:
            raise Hot3Error("CORRUPT", "对象不是单链接常规文件（符号链接／重解析点／被硬链接）", {"sha": sha})
        data = self._read_regular(path)
        if data is None:
            raise Hot3Error("CORRUPT", "对象缺失", {"sha": sha})
        if verified is None:
            if bytes_digest(data) != sha:
                raise Hot3Error("CORRUPT", "对象摘要不符", {"sha": sha})
        elif data != verified:
            # 本进程早先读过并复核过这个对象：盘上现在不是那一份了。仍然每次读都核对，只省掉重复的摘要计算
            raise Hot3Error("CORRUPT", "对象摘要不符", {"sha": sha})
        self._remember(sha, data)
        return data

    def has(self, sha):
        try:
            self.get(sha)
            return True
        except Hot3Error:
            return False

    # ---- JSON 记录
    def read_json(self, path):
        key = str(Path(path).relative_to(self.root))
        if self._mem is not None and key in self._mem.setdefault("json", {}):
            value = self._mem["json"][key]
            return None if value is None else json.loads(value)
        try:
            data = self._read_regular(path)
        except Hot3Error:
            if self._mem is None:
                raise
            data = None
        if data is None:
            return None
        if len(data) > MAX_RECORD_BYTES:
            raise Hot3Error("CORRUPT", "协议记录超过大小上限：" + Path(path).name)
        try:
            obj = json.loads(data.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            raise Hot3Error("CORRUPT", "协议记录不是合法 JSON：" + Path(path).name, {"path": Path(path).name})
        if not isinstance(obj, dict):
            raise Hot3Error("CORRUPT", "协议记录不是对象：" + Path(path).name, {"path": Path(path).name})
        return obj

    def write_json(self, path, obj, mode=0o600):
        data = (canonical(obj) + "\n").encode("utf-8")
        if self._mem is not None:
            self._mem.setdefault("json", {})[str(Path(path).relative_to(self.root))] = data.decode("utf-8")
            return
        write_bytes_atomic(path, data, mode)

    # ---- 修订
    def read_rev(self, task_id, rev):
        if not _TASK_RE.fullmatch(task_id or "") or not _REV_RE.fullmatch(rev or ""):
            raise Hot3Error("CORRUPT", "修订引用不合法", {"task": str(task_id)[:40], "rev": str(rev)[:40]})
        row = self.read_json(self.rev_path(task_id, rev))
        if row is None:
            raise Hot3Error("CORRUPT", "修订清单缺失：" + rev, {"rev": rev})
        return row

    def put_rev(self, rev):
        """修订不可变：已存在时内容身份必须相同，否则是同名不同内容的损坏。冻结时刻、冻结序号与冻结那一刻的主干顶是
        「这一次冻结」的记录，只记第一次，不进内容身份（见 revision_identity）。
        复用已有修订时刷新它的修改时刻：回收据此知道「这个从未生效的旧修订此刻有人重新冻结、正要引用它」。
        刷新时发现它刚被回收收走（判完到删之间），就按新修订重写一份同样的——内容身份相同，重写即复原。"""
        path = self.rev_path(rev["taskId"], rev["rev"])
        existing = self.read_json(path)
        if existing is not None:
            if revision_identity(existing) != revision_identity(rev):
                raise Hot3Error("CORRUPT", "修订名相同而内容不同：" + rev["rev"], {"rev": rev["rev"]})
            if self._mem is None and not _refresh_or_none(path):
                self.write_json(path, rev)
            if existing.get("rev") != "r" + revision_identity(existing)[:16]:
                self._carry_legacy_floor(rev["taskId"])   # 沿用的是旧规则的号：时刻标记跟着走，它下一次仍算「标记之前」的那一批
            return
        self.write_json(path, rev)

    def _carry_legacy_floor(self, task_id):
        """沿用的旧号修订被重新冻结复用，修改时刻刷新到了此刻。revision_name 只在「时刻标记之前写的文件」里找旧号，
        标记不跟着走，下一次同一份内容冻结就找不到它、另起一个新号。标记不在就什么都不做（下一次冻结重建的标记晚于刷新过的
        文件，照样找得到）；修改时刻改不了就原子地换一份新的（修改时刻是此刻）——留着一个早于刷新时刻的标记，下一次只扫它
        之前的文件，找不到这一份。换不了也只能由它去：那时下一次另起新号，和没有这一步一样。"""
        marker = self.root / "revs" / task_id / LEGACY_FLOOR
        try:
            if marker.exists():
                try:
                    os.utime(str(marker), None)
                except OSError:
                    write_bytes_atomic(marker, b"1\n")
        except OSError:
            pass

    # ---- 事务
    def read_tx(self, tx_id):
        if not _TX_RE.fullmatch(tx_id or ""):
            raise Hot3Error("CORRUPT", "事务号不合法", {"tx": str(tx_id)[:40]})
        return self.read_json(self.tx_path(tx_id))

    def write_tx(self, tx):
        self.write_json(self.tx_path(tx["txId"]), tx)

    # ---- 权威活动清单
    def load(self):
        """权威活动清单；没有活动层返回 None；存在但损坏抛 CORRUPT（损坏拒绝执行）。"""
        data = self.read_json(self.manifest_path)
        if data is None:
            return None
        return validate_manifest(data)

    def save(self, manifest):
        validate_manifest(manifest)
        self.write_json(self.manifest_path, manifest)

    def active(self):
        """活动层是否已在：权威清单在（或在了但已损坏——损坏的层同样不许旧工具绕过协议覆盖）。"""
        return self.manifest_path.exists() or self.manifest_path.is_symlink()


def layer_active(runtime_dir):
    """目标运行目录是否已有 hot3 活动层（只看权威清单在不在，不读内容、不建任何东西）。"""
    path = Path(os.path.abspath(os.fspath(runtime_dir))) / ".main-gen" / "hot3" / "store.json"
    return path.exists() or path.is_symlink()


def _is_int(value, minimum=0):
    return isinstance(value, int) and not isinstance(value, bool) and value >= minimum


def _valid_file_entry(entry, where):
    if not isinstance(entry, dict) or not isinstance(entry.get("kind"), str):
        raise Hot3Error("CORRUPT", where + "：文件条目不是对象")
    kind = entry["kind"]
    if kind not in ("plain", "shards"):
        raise Hot3Error("CORRUPT", where + "：文件粒度不合法")
    sha = entry.get("sha")
    if sha is not None and not _SHA_RE.fullmatch(sha):
        raise Hot3Error("CORRUPT", where + "：摘要不合法")
    if kind == "shards":
        shards = entry.get("shards")
        if not isinstance(shards, dict) or not all(_UNIT_RE.fullmatch(k) and _SHA_RE.fullmatch(v or "")
                                                   for k, v in shards.items()):
            raise Hot3Error("CORRUPT", where + "：分片表不合法")
    return True


def composition_digests(composition):
    """向量摘要（谁以哪个修订参与、什么顺序）与内容摘要（投影到磁盘的字节）分开算：成员归属变化只动向量，
    字节没变就是等效，不虚构 reload。"""
    vector = content_digest({"baseline": composition["baseline"], "order": composition["order"],
                             "tasks": composition["tasks"]})
    content = content_digest({"files": {name: {"sha": row.get("sha"), "shards": row.get("shards"), "deleted": bool(row.get("deleted"))}
                                        for name, row in composition["files"].items()}})
    return vector, content


def validate_manifest(data):
    where = "store.json"
    if data.get("schema") != SCHEMA:
        raise Hot3Error("CORRUPT", where + "：schema 不受支持")
    if not isinstance(data.get("targetId"), str) or not data["targetId"]:
        raise Hot3Error("CORRUPT", where + "：缺 targetId")
    if not _is_int(data.get("generation")):
        raise Hot3Error("CORRUPT", where + "：generation 不合法")
    baseline = data.get("baseline")
    if not isinstance(baseline, dict) or not _SHA_RE.fullmatch(baseline.get("digest") or "") \
            or not isinstance(baseline.get("files"), dict):
        raise Hot3Error("CORRUPT", where + "：基线不合法")
    for name, entry in baseline["files"].items():
        if not _NAME_RE.fullmatch(name):
            raise Hot3Error("CORRUPT", where + "：基线文件名不合法")
        _valid_file_entry(entry, "baseline/" + name)
    if content_digest({"files": baseline["files"]}) != baseline["digest"]:
        raise Hot3Error("CORRUPT", where + "：基线摘要不符")
    comp = data.get("composition")
    if not isinstance(comp, dict) or not isinstance(comp.get("order"), list) or not isinstance(comp.get("tasks"), dict) \
            or not isinstance(comp.get("files"), dict) or comp.get("baseline") != baseline["digest"]:
        raise Hot3Error("CORRUPT", where + "：活动组合不合法")
    for name, entry in comp["files"].items():
        if not _NAME_RE.fullmatch(name):
            raise Hot3Error("CORRUPT", where + "：组合文件名不合法")
        _valid_file_entry(entry, "composition/" + name)
    if sorted(comp["order"]) != sorted(comp["tasks"]) or len(comp["order"]) != len(set(comp["order"])):
        raise Hot3Error("CORRUPT", where + "：组合的 order 与 tasks 不一致")
    if not all(_TASK_RE.fullmatch(t or "") and _REV_RE.fullmatch(r or "") for t, r in comp["tasks"].items()):
        raise Hot3Error("CORRUPT", where + "：组合的任务引用不合法")
    vector, content = composition_digests(comp)
    if comp.get("vectorDigest") != vector or comp.get("contentDigest") != content:
        raise Hot3Error("CORRUPT", where + "：组合摘要不符")
    tasks = data.get("tasks")
    if not isinstance(tasks, dict):
        raise Hot3Error("CORRUPT", where + "：任务登记不合法")
    for task_id, row in tasks.items():
        if not _TASK_RE.fullmatch(task_id) or not isinstance(row, dict) or row.get("state") not in TASK_STATES:
            raise Hot3Error("CORRUPT", where + "：任务条目不合法")
        if any(row.get(key) is not None and not _is_int(row[key]) for key in ("version", "activeSeq")):
            raise Hot3Error("CORRUPT", where + "：任务版本号／冻结序号不合法：" + task_id[:8])
        if row["state"] == "active" and comp["tasks"].get(task_id) != row.get("rev"):
            raise Hot3Error("CORRUPT", where + "：活动任务的修订与组合不一致：" + task_id[:8])
        if row["state"] != "active" and task_id in comp["tasks"]:
            raise Hot3Error("CORRUPT", where + "：非活动任务出现在组合里：" + task_id[:8])
    pending = data.get("pending")
    if not isinstance(pending, list) or not all(_TX_RE.fullmatch(t or "") for t in pending) or len(set(pending)) != len(pending):
        raise Hot3Error("CORRUPT", where + "：未决事务表不合法")
    if data.get("head") is not None and not _TX_RE.fullmatch(data["head"]):
        raise Hot3Error("CORRUPT", where + "：head 不合法")
    if data.get("compositionVersion") is not None and not _is_int(data["compositionVersion"]):
        raise Hot3Error("CORRUPT", where + "：组合版本号不合法")
    if data.get("activation") is not None and not isinstance(data["activation"], dict):
        raise Hot3Error("CORRUPT", where + "：生效记录不合法")
    trusted = data.get("trusted", [])
    if not isinstance(trusted, list) or not all(isinstance(t, dict) and _is_int(t.get("generation"))
                                                and isinstance(t.get("tasks"), dict)
                                                and t.get("verified") in (None, True, False) for t in trusted):
        raise Hot3Error("CORRUPT", where + "：可信组合栈不合法")
    good = data.get("previousGood")
    if good is not None and (not isinstance(good, dict) or not _is_int(good.get("generation")) or not isinstance(good.get("tasks"), dict)):
        raise Hot3Error("CORRUPT", where + "：previousGood 不合法")
    limits = data.get("limits", {})
    if not isinstance(limits, dict) or not all(k == "objectStoreBytes" and _is_int(v, 1) for k, v in limits.items()):
        raise Hot3Error("CORRUPT", where + "：limits 不合法")
    epochs = data.get("epochs")
    if not isinstance(epochs, dict) or not all(_GROUP_RE.fullmatch(k or "") and _is_int(v) for k, v in epochs.items()):
        raise Hot3Error("CORRUPT", where + "：epoch 高水位不合法")
    kept = data.get("kept", {})
    if not isinstance(kept, dict) or not all(_NAME_RE.fullmatch(k or "") and _SHA_RE.fullmatch(v or "") for k, v in kept.items()) \
            or any(not comp["files"].get(k, {}).get("deleted") for k in kept):
        raise Hot3Error("CORRUPT", where + "：留盘表不合法")
    if any(not isinstance(row.get("history", []), list)
           or not all(isinstance(h, dict) and _REV_RE.fullmatch(h.get("rev") or "") and _is_int(h.get("at")) for h in row.get("history", []))
           for row in tasks.values()):
        raise Hot3Error("CORRUPT", where + "：激活历史不合法")
    return data


def target_identity(runtime_dir):
    """targetId = 规范化真实运行根的摘要：符号链接折平、不区分大小写的卷取卷上的真实拼写、按平台归一——与部署锁的
    键同源（runtime_lock.canonical_path），同一个目录的几种拼写是同一个目标。运行目录被移动后对不上即拒绝写入。"""
    return hashlib.sha256(("zusage-hot3-target\0" + canonical_path(runtime_dir)).encode("utf-8")).hexdigest()[:32]


# ---------- 请求身份 ----------
def request_key(*, target_id, repo_id, caller_task_id, subject_task_id, operation, request_id):
    """请求身份：同一个 requestId 只在「目标运行目录 × 调用任务 × 目标任务 × 操作」之内才是同一个请求。
    任务身份用 taskId（工作树私有 gitdir 里的 UUID：目录移动、分支改名、同名重建都不改变它）。内容寻址，
    不含路径与时钟；请求记录按它命名，未经验证的 requestId 永远不拼进任何路径。"""
    return hashlib.sha256(canonical({
        "schema": REQUEST_SCHEMA, "targetId": target_id, "repoId": repo_id, "callerTaskId": caller_task_id,
        "subjectTaskId": subject_task_id, "operation": operation, "requestId": request_id,
    }).encode("utf-8")).hexdigest()


def _cached_result_ok(record):
    """请求记录里的结果缓存成不成形（结局、类别、消息齐全）。不成形的缓存不返回给调用者，也不让它把 CLI 带崩。"""
    res = (record or {}).get("result")
    return isinstance(res, dict) and all(isinstance(res.get(key), str) for key in ("schema_version", "outcome", "kind", "message"))


def request_fingerprint(arguments):
    """请求参数指纹：只含业务参数的规范化形式（点名文件、显式目标修订、--expect-revision、依赖选择、操作选项）。
    --reason、--wait、--report-json、--dry-run 这类非业务参数不进。同一请求身份而指纹不同即 REQUEST_ID_CONFLICT：
    既不静默执行成第二个操作，也不错误返回旧结果。"""
    return content_digest({"schema": REQUEST_SCHEMA, "arguments": arguments})


def next_freeze_seq(store, task_id):
    """任务级冻结序号：单调 +1，不看时钟。同任务的候选谁先谁后按它定（时钟回拨、睡眠唤醒、同一毫秒两次冻结
    都乱不了序），内容哈希不是时间先后。只在部署锁外被同任务的两个冻结进程竞争，用任务私有的小锁串行。"""
    if not _TASK_RE.fullmatch(task_id or ""):
        raise Hot3Error("CORRUPT", "任务号不合法")
    folder = store.root / "candidates"
    folder.mkdir(parents=True, exist_ok=True)
    seq_path = folder / (task_id + ".seq")
    with file_lock(folder / (task_id + ".lock"), timeout=30.0):
        try:
            seq = int(seq_path.read_text(encoding="utf-8").strip() or 0) if seq_path.is_file() and not seq_path.is_symlink() else 0
        except ValueError:
            seq = 0
        write_bytes_atomic(seq_path, ("%d\n" % (seq + 1)).encode("utf-8"))
    return seq + 1


# ---------- 会话与任务身份 ----------
_SESSION_NONCE = secrets.token_hex(6)


def session_id():
    """sessionId = PID + 启动随机数：同一进程重复调用恒等，不同进程（含 PID 复用）必不相同。"""
    return {"pid": os.getpid(), "nonce": _SESSION_NONCE}


def same_session(a, b):
    return isinstance(a, dict) and isinstance(b, dict) and a.get("pid") == b.get("pid") and a.get("nonce") == b.get("nonce")


_PS_LSTART = "%a %b %d %H:%M:%S %Y"
START_ZONE = None if os.name == "nt" else "UTC"   # startedAt 按哪个时区取的文本（Windows 是进程创建时间的数字串，没有时区）


def _process_started(pid, utc=True):
    """进程的启动时刻——PID 复用的判别身份（登记在事务的所有者条目里，接管时比对）；取不到返回 None。
    POSIX 取 ps 的 lstart，以固定的区域设置与时区运行：这段文本随 LC_TIME 本地化、又按 TZ 换算成当地时间，
    语言环境或时区不同的两个会话对同一个活进程会得到不同的文字，曾把活着的所有者判成「不在」而去接管它的事务。
    utc=False 按会话自己的时区取：只用来和升级前登记的记录比（那时各会话写的是自己的当地时间）。"""
    if os.name == "nt":
        return _process_started_nt(pid)
    fixed = {"LC_ALL": "C", "LANG": "C", "LC_TIME": "C"}
    if utc:
        fixed["TZ"] = "UTC0"
    try:
        proc = subprocess.run(["ps", "-o", "lstart=", "-p", str(pid)], capture_output=True, encoding="utf-8",
                              errors="replace", timeout=5, creationflags=NO_WINDOW, env=dict(os.environ, **fixed))
    except (OSError, subprocess.TimeoutExpired, ValueError):
        return None
    return (proc.stdout.strip() or None) if proc.returncode == 0 else None


def _process_started_nt(pid):
    """Windows 没有 ps：取进程创建时间（FILETIME，100 纳秒单位）——PID 被别的进程复用时它必然不同。
    只申请查询权限、不发任何信号；进程不在、已退出、不归当前用户或查询失败都返回 None（调用方按「取不到」处理：
    此前 Windows 上恒返回 None，等于这条防线下线——每日巡检 2026-12-25 WDA-481）。"""
    import ctypes

    class _FileTime(ctypes.Structure):
        _fields_ = [("low", ctypes.c_ulong), ("high", ctypes.c_ulong)]

    try:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.OpenProcess.restype = ctypes.c_void_p
        kernel32.OpenProcess.argtypes = [ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong]
        kernel32.GetProcessTimes.argtypes = [ctypes.c_void_p] + [ctypes.POINTER(_FileTime)] * 4
        kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
        handle = kernel32.OpenProcess(0x1000, False, pid)   # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return None
        try:
            created, exited, kernel, user = (_FileTime() for _ in range(4))
            if not kernel32.GetProcessTimes(handle, ctypes.byref(created), ctypes.byref(exited),
                                            ctypes.byref(kernel), ctypes.byref(user)):
                return None
            if exited.low or exited.high:
                return None   # 已经退出（进程对象只是还被别的句柄留着）
            return str((created.high << 32) | created.low)
        finally:
            kernel32.CloseHandle(handle)
    except Exception:
        return None


def _lstart_epoch(text, utc=False):
    """ps lstart 文本 → epoch 秒。utc=True 按 UTC 文本解析（现行记录：与读它的会话在哪个时区无关）；否则按会话的
    本地时间解析（升级前的记录是登记那个会话的当地时间）。解析不了返回 None（旧版本在别的区域设置下写下的记录）。"""
    try:
        parsed = time.strptime(str(text).strip(), _PS_LSTART)
        return int(calendar.timegm(parsed) if utc else time.mktime(parsed))
    except (ValueError, TypeError, OverflowError, OSError):
        return None


def owner_alive(owner, alive=None):
    """事务所有者是否仍在：进程在，且（取得到时）启动时刻与登记的一致——PID 复用不算在。
    现行记录带时区标记（startedZone）：登记与比对两边都是 UTC 文本，与两个会话各自的 TZ 无关。升级前的记录没有标记、
    是登记那个会话的当地时间，而无从知道那是哪个时区：差值恰好是某个时区偏移（整刻钟）就证明不了它不在。
    文字对不上时按解析出的时刻比；两边有一边解析不了就当它还在——证明不了「不在」就不接管：错接管一个活着的所有者
    会让两个进程驱动同一个事务，而多等一会儿只是等满等待窗后如实报在途。"""
    if not isinstance(owner, dict) or not _is_int(owner.get("pid"), 1):
        return False
    alive_fn = alive or process_alive
    if not alive_fn(owner["pid"]):
        return False
    recorded = owner.get("startedAt")
    utc = owner.get("startedZone") == "UTC"
    started = _process_started(owner["pid"], utc=utc)
    if started is None or not recorded:
        return True   # 取不到当前进程的启动时刻：证明不了它不在
    if isinstance(recorded, str) and recorded.isdigit():
        return started == recorded   # Windows：进程创建时间的数字串——不相等就是 PID 被别的进程复用了
    if started == recorded:
        return True
    now_epoch, was_epoch = _lstart_epoch(started, utc), _lstart_epoch(recorded, utc)
    if now_epoch is None or was_epoch is None:
        return True
    if not utc:
        # 两边都是当地时间、都按本地时间解析：本地偏移相消，差值只剩「登记的会话与本会话的时区差」。
        # 上界是两个偏移相加（UTC+14 对 UTC−12，26 小时）
        gap = abs(now_epoch - was_epoch)
        return gap <= 26 * 3600 + 1 and min(gap % 900, 900 - gap % 900) <= 1
    return abs(now_epoch - was_epoch) <= 1


def _read_uuid(uuid_file):
    """任务 UUID 文件里的合法 UUID；不是合法 UUID（空文件、半截、被改动）返回 None。"""
    try:
        if uuid_file.is_symlink() or not uuid_file.is_file():
            return None
        value = uuid_file.read_text(encoding="utf-8").strip()
    except OSError:
        return None
    return value if _TASK_RE.fullmatch(value) else None


def _create_uuid(uuid_file):
    """任务 UUID 落在 worktree 私有 gitdir 里。O_EXCL 创建：并发的首次部署只有一个进程建得出文件，后来者等它写完
    （创建与写入之间有一个瞬间是空文件）。等到的一直不是合法 UUID（创建方在两步之间崩了、盘满）就在文件锁内
    换一个新的——带着空任务号往下走会到处留下越位的文件，而且每次都失败。"""
    uuid_file.parent.mkdir(parents=True, exist_ok=True)
    value = secrets.token_hex(16)
    try:
        fd = os.open(str(uuid_file), os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0), 0o600)
    except FileExistsError:
        current, deadline = _read_uuid(uuid_file), time.monotonic() + 5.0
        while current is None and time.monotonic() < deadline:
            time.sleep(0.005)
            current = _read_uuid(uuid_file)
        if current is not None:
            return current
        with file_lock(uuid_file.with_name(uuid_file.name + ".lock"), timeout=30.0):
            current = _read_uuid(uuid_file)   # 等到锁的时候别的进程可能已经修好了
            if current is not None:
                return current
            if uuid_file.is_symlink():
                raise Hot3Error("CORRUPT", "任务 UUID 文件是符号链接，不写穿：" + str(uuid_file), {"path": uuid_file.name})
            write_bytes_atomic(uuid_file, (secrets.token_hex(16) + "\n").encode("utf-8"))
            return _read_uuid(uuid_file)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(value + "\n")
        handle.flush()
        os.fsync(handle.fileno())
    return value


def task_identity(work_dir, create=False, transient=False):
    """任务身份：repoId 绑定克隆的 common-dir，taskId 持久在 worktree 私有 gitdir 的 UUID 文件里；分支与路径
    只作显示。不是 Git 工作树返回 None。create=False 时不落任何文件（只读命令不注册任务）。"""
    work_dir = Path(os.path.realpath(os.path.abspath(os.fspath(work_dir))))   # 身份比对用规范路径（/var ↔ /private/var）
    # 一次 rev-parse 取齐三样（早先各起一个 git 进程）；任何一样取不到都不登记
    facts = (_git(work_dir, "rev-parse", "--absolute-git-dir", "--git-common-dir", "--abbrev-ref", "HEAD") or b"") \
        .decode("utf-8", "replace").splitlines()
    git_dir = facts[0].strip() if len(facts) >= 3 and facts[0].strip() else None
    common = facts[1].strip() if git_dir else None
    branch = facts[2].strip() if git_dir else None
    if not git_dir or not common:
        return None
    common_real = os.path.realpath(common if os.path.isabs(common) else os.path.join(str(work_dir), common))
    git_dir_real = os.path.realpath(git_dir)
    uuid_file = Path(git_dir_real) / UUID_FILE
    task_id = ""
    try:
        if uuid_file.is_file() and not uuid_file.is_symlink():
            task_id = uuid_file.read_text(encoding="utf-8").strip()
    except OSError:
        task_id = ""
    if not _TASK_RE.fullmatch(task_id):
        if not create:
            if not transient:
                return None
            task_id = secrets.token_hex(16)   # 干跑用的一次性身份：不落文件，只在本次组合里代表「本树」
        else:
            task_id = _create_uuid(uuid_file)
    return {"taskId": task_id,
            "repoId": hashlib.sha256(os.path.normcase(common_real).encode("utf-8")).hexdigest()[:32],
            "gitdirId": hashlib.sha256(os.path.normcase(git_dir_real).encode("utf-8")).hexdigest()[:16],
            "path": str(work_dir), "label": work_dir.name or str(work_dir),
            "branch": "(detached)" if branch == "HEAD" else (branch or "(unknown)")}


def task_ref(task_id, label):
    """报告里的任务引用：短号＋标签，不带绝对路径（报告要能直接当证据入库）。"""
    return {"taskId": task_id, "short": task_id[:8], "label": label}


# ---------- 冻结 ----------
def read_units(host, work_dir, names):
    """一次枚举工作树的部署单元：分片型产物按分片读（未提交、暂存与允许的新文件一并取最终字节，不叠加
    index），单文件按源码相对路径读。返回 {文件名: {"kind": "shards", "shards": {..}} | {"kind": "plain", "data": ..}}。"""
    work_dir = Path(work_dir)
    units = {}
    for name in names:
        spec = host._BUNDLE_SPECS.get(name)
        if spec is not None and (work_dir / spec[1]).is_dir():
            units[name] = {"kind": "shards", "shards": host.worktree_bundle_parts(work_dir, spec[1])}
        else:
            units[name] = {"kind": "plain", "data": host.read_bytes(work_dir / host.source_rel(name))}
    return units


def _units_digest(units):
    digest = hashlib.sha256()
    for name in sorted(units):
        digest.update(name.encode("utf-8") + b"\0")
        unit = units[name]
        if unit["kind"] == "shards":
            for key in sorted(unit["shards"]):
                digest.update(key.encode("utf-8") + b"\0" + bytes_digest(unit["shards"][key]).encode("ascii"))
        else:
            digest.update(bytes_digest(unit["data"]).encode("ascii"))
    return digest.hexdigest()


def stable_snapshot(host, work_dir, names, tries=SNAPSHOT_TRIES, probe=None):
    """稳定快照：前后两次枚举的摘要一致才认（新增、删除、同 mtime 改写都会让摘要变）；有界重试后仍不稳定
    就拒绝——无法证明输入完整时不发布。probe 是测试钩子：每次枚举后调用一次，用来在两次枚举之间改盘。"""
    first = read_units(host, work_dir, names)
    first_digest = _units_digest(first)
    for _ in range(max(1, tries)):
        if probe is not None:
            probe()
        again = read_units(host, work_dir, names)
        if _units_digest(again) == first_digest:
            return first
        first, first_digest = again, _units_digest(again)
    raise Hot3Error("SNAPSHOT_UNSTABLE", "冻结期间工作树仍在变化（两次枚举摘要不一致）",
                    {"files": sorted(names)[:16]})


def _delta_entry(work, base, put):
    if work == base:
        return None
    return {"op": "add" if base is None else ("delete" if work is None else "modify"),
            "base": None if base is None else put(base), "new": None if work is None else put(work)}


def _build_from_shards(host, name, parts, tool_dir):
    """用固定可信 builder（tool_dir）把一份分片快照拼成产物。不读任何工作树的根产物。"""
    with tempfile.TemporaryDirectory(prefix="zusage-hot3-build-") as tmp_root:
        spec = host._BUNDLE_SPECS[name]
        for key, data in parts.items():
            dst = Path(tmp_root) / spec[1] / key
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(data)
        data, err = host.assemble_bundle_from_tree(tmp_root, name, builder_root=tool_dir)
    if err is not None or data is None:
        raise Hot3Error("VERIFICATION_FAILED", name + " 的冻结分片拼不出产物：" + (err or "构建器没有产出"), {"file": name})
    return data


def _case_alias(keys):
    folded = {}
    for key in sorted(keys):
        if key.casefold() in folded:
            return folded[key.casefold()], key
        folded[key.casefold()] = key
    return None


def revision_identity(body):
    """修订的内容身份（修订号由它算）：任务、分叉点、增量、依赖、ABI、构建指纹、范围。修订号、冻结时刻、冻结序号与
    冻结那一刻的主干顶（fork.main，只作诊断留痕、全程只写不读）都不进身份——主干上一个无关提交不该让同一份增量
    变成另一个修订、在激活历史里多出一条。"""
    row = {k: v for k, v in body.items() if k not in ("rev", "frozenAt", "freezeSeq")}
    fork = dict(row.get("fork") or {})
    fork.pop("main", None)
    row["fork"] = fork
    return content_digest(row)


LEGACY_FLOOR = ".new-rule-since"


def _legacy_floor(store, task_id):
    """按旧规则命名的修订只可能出自升级之前。这个任务第一次按现行规则冻结时记下时刻（.new-rule-since 的修改时刻），
    之后找旧号只看这个时刻之前写的修订文件：扫描量固定在升级前的那一批，不随历史增长。标记写不出返回 None（全扫）。"""
    marker = store.root / "revs" / task_id / LEGACY_FLOOR
    try:
        if not marker.exists():
            write_bytes_atomic(marker, b"1\n")
        return marker.stat().st_mtime
    except OSError:
        return None


def revision_name(store, task_id, body):
    """这份修订内容的修订号。内容身份相同的修订只用一个号：按现行规则算出来的号在盘上没有时，再看这个任务有没有
    内容相同、只是按旧规则（把冻结时的主干顶也算进了号里）命名的修订——有就沿用它，不另造一个同内容的新号。"""
    name = "r" + revision_identity(body)[:16]
    if store.read_json(store.rev_path(task_id, name)) is None and not store.volatile:
        wanted = revision_identity(body)
        folder = store.root / "revs" / task_id
        try:
            entries = sorted(os.scandir(str(folder)), key=lambda entry: entry.name) if folder.is_dir() else []
        except OSError:
            entries = []
        if any(entry.name.endswith(".json") for entry in entries):
            floor = _legacy_floor(store, task_id)
            for entry in entries:
                if not entry.name.endswith(".json") or entry.is_symlink():
                    continue
                try:
                    if floor is not None and entry.stat(follow_symlinks=False).st_mtime > floor:
                        continue   # 标记之后写的都是按现行规则命名的
                    stored = store.read_json(folder / entry.name)
                except (OSError, Hot3Error):
                    continue
                if isinstance(stored, dict) and stored.get("taskId") == task_id and revision_identity(stored) == wanted:
                    return stored.get("rev") or name
    return name


def freeze_revision(store, host, work_dir, task_id, names, *, depends=None, tool_dir=None, log=None, freeze_seq=None):
    """冻结 work_dir 相对其分叉基线的部署增量，写成不可变修订。只读本树字节，不跑任何构建器，不触碰任何同伴工作树。
    相对分叉点没有增量时返回 None。

    分片型文件只冻结分片增量（改动的分片旧／新字节）：产物由组合阶段按分片重建并过转换验证，修订里不存产物级快照。
    早先每个分片型文件都现建两份产物级前后字节存进对象库，给「运行目录该文件是整体封存的遗留字节」做产物级移植——
    可部署的分片型文件全都是转换产物，那种情形的合并结果过不了转换验证、本来就会被 UNVERIFIABLE_PRODUCT 挡下，
    快照从没写出过一次；代价却是每发一次 overlay.js 对象库涨 10MB、冻结多花一秒多。读旧修订时仍认 products 字段。

    freeze_seq 是这一次冻结的序号（next_freeze_seq）：同任务的候选谁先谁后按它定，不进修订号（修订号是内容身份，
    同一份增量重复冻结得到同一个修订；再次发布旧内容是新的发布意图，只是修订同名）。冻结时刻只作诊断留痕。"""
    log = log or (lambda *_a, **_k: None)
    work_dir, tool_dir = Path(work_dir), Path(tool_dir or work_dir)
    fork = host.git_fork_base(work_dir)
    if not fork:
        raise Hot3Error("ABORTED", "取不到工作树的分叉基线（不是 Git 工作树或没有 HEAD）")
    units = stable_snapshot(host, work_dir, names)
    delta, products, blobs = {}, {}, []   # products 恒空：保留字段，读旧修订时仍认
    # 单文件的基线字节一次取齐（逐文件起 git show 是冻结阶段子进程数的大头）。
    # 读的还是同一个提交、同样的字节；提交里没有这个路径就是 None
    plain = [name for name in sorted(units) if host._BUNDLE_SPECS.get(name) is None]
    batch = host.git_blobs(work_dir, fork, [host.source_rel(name) for name in plain]) if plain else {}
    base_blobs = {name: batch.get(host.source_rel(name)) for name in plain}

    def put(data):
        sha = store.put(data)
        blobs.append((sha, bytes(data)))
        return sha
    for name in sorted(units):
        unit = units[name]
        spec = host._BUNDLE_SPECS.get(name)
        if unit["kind"] == "shards":
            base_parts = host.git_tree_parts(work_dir, fork, spec[1]) or {}
            alias = _case_alias(set(base_parts) | set(unit["shards"]))
            if alias:
                raise Hot3Error("CONFLICT", name + " 的分片名只有大小写不同（大小写别名），拒绝冻结",
                                {"file": name, "unit": alias[1], "kind": "CASE_ALIAS"})
            shards = {}
            for key in sorted(set(base_parts) | set(unit["shards"])):
                entry = _delta_entry(unit["shards"].get(key), base_parts.get(key), put)
                if entry is not None:
                    shards[key] = entry
            if shards:
                delta[name] = {"kind": "shards", "shards": shards}
        else:
            entry = _delta_entry(unit["data"], base_blobs.get(name), put)
            if entry is not None:
                delta[name] = {"kind": "plain", "op": entry["op"], "base": entry["base"], "new": entry["new"]}
    if not delta:
        return None   # 相对分叉点没有任何部署增量：不建修订（空计划不建代）
    # 分叉点只有 base，不记冻结那一刻的主干顶：它只写不读，记进修订号的话主干上一个无关提交就让同一份增量
    # 变成另一个修订（读旧修订时仍认 fork.main，不进内容身份）
    body = {"schema": SCHEMA, "taskId": task_id, "fork": {"base": fork},
            "delta": delta, "products": products, "depends": dict(sorted((depends or {}).items())), "abi": ABI,
            "build": tool_fingerprint(host, tool_dir), "scope": sorted(units)}
    body["rev"] = revision_name(store, task_id, body)   # 修订号＝内容身份：同一份增量重复冻结得到同一个修订
    body["frozenAt"] = int(time.time() * 1000)      # 冻结时刻只是诊断留痕，不进修订号
    if freeze_seq is not None:
        body["freezeSeq"] = freeze_seq
    store.put_rev(body)
    _ensure_objects(store, blobs)   # 冻结在锁外：复查刚存的对象没被并发的回收按「修订还没写出来」收走
    store.write_json(store.candidate_path(task_id), {"rev": body["rev"], "frozenAt": body["frozenAt"],
                                                     "scope": body["scope"], "at": time.time(),
                                                     **({"seq": freeze_seq} if freeze_seq is not None else {})})
    log(f"冻结      {body['rev']}：任务 {task_id[:8]} 相对分叉点 {fork[:10]} 的部署增量 {len(delta)} 个文件")
    return body


def _ensure_objects(store, blobs):
    """冻结收尾：刚写进修订的对象此刻都还在。冻结在锁外、回收在锁内，两边各看各的——回收按修订文件算根集，
    本修订还没写出来时它引用的对象可能被当成垃圾收走（复用一个早就在库里的对象时尤其如此）。复查到缺的就按
    手里的字节补回去；修订随后一定写得出，不留「修订在、对象没了」的坏链。"""
    if store.volatile:
        return
    for sha, data in blobs:
        if not os.path.lexists(str(store.object_path(sha))):
            store.put(data)


def tool_fingerprint(host, tool_dir):
    """构建输入与工具链指纹：builder 字节、转换验证器材。摘要缓存与重建判定都带它。"""
    out = {}
    for name, spec in sorted(host._BUNDLE_SPECS.items()):
        path = Path(tool_dir) / spec[0]
        if path.is_file():
            out[name] = bytes_digest(path.read_bytes())
    out["verifier"] = host._verifier_fingerprint()
    return out


# ---------- 组合 ----------
ABSENT = "absent"   # 冲突报告里「这一侧没有这个文件／分片」的显式记号：双方永远都报，不用 None 含糊过去

_OBJECT_CACHE = {}                 # 本进程复核过摘要的对象：(对象库根, sha) → 当时验过的字节。只是比对基准——每次读仍读盘逐字节比对
_OBJECT_CACHE_BYTES = 0
_OBJECT_CACHE_LIMIT = 96 * 1024 * 1024


def _conflict(kind, name, unit, ours=None, theirs=None, detail="", members=None, task=None):
    """一条冲突报告：冲突单元、双方摘要（缺的一侧写 absent）、组合里现有的归属成员、被拒的候选任务。"""
    return {"kind": kind, "file": name, "unit": unit, "ours": ours or ABSENT, "theirs": theirs or ABSENT,
            "detail": detail, "members": list(members or []), "task": task}


def _edits(base, other):
    """基线 → 另一侧的逐行改动：[(基线起始行, 基线结束行, 新行列表)]，零上下文（相邻的不同行改动互不重叠）。"""
    matcher = difflib.SequenceMatcher(None, base, other, autojunk=False)
    return [(i1, i2, other[j1:j2]) for tag, i1, i2, j1, j2 in matcher.get_opcodes() if tag != "equal"]


def merge3_lines(base, ours, theirs):
    """零上下文逐行三方合并（diff3）：以基线行坐标对齐两侧改动，不重叠就都采纳，重叠（含同一位置的两次插入）
    即冲突。git merge-file 按带上下文的块比较，相隔几行的两处改动会被并成一块而报假冲突；它是主合并器，这里是
    冲突时的复核：只有两侧改的基线行范围完全不重叠才放行。返回 (是否无冲突, 字节)。"""
    tail = b"\n" if (base.endswith(b"\n") or ours.endswith(b"\n") or theirs.endswith(b"\n")) else b""
    split = lambda data: data.split(b"\n")
    b, o, t = split(base), split(ours), split(theirs)
    a_ops, c_ops = _edits(b, o), _edits(b, t)
    i = j = pos = 0
    out = []
    while i < len(a_ops) or j < len(c_ops):
        if j >= len(c_ops) or (i < len(a_ops) and a_ops[i][1] <= c_ops[j][0] and a_ops[i][0] < c_ops[j][0]):
            op = a_ops[i]
            i += 1
        elif i >= len(a_ops) or (c_ops[j][1] <= a_ops[i][0] and c_ops[j][0] < a_ops[i][0]):
            op = c_ops[j]
            j += 1
        else:
            a, c = a_ops[i], c_ops[j]
            if a == c:   # 两侧做了同样的改动：采纳一次
                op = a
                i += 1
                j += 1
            else:
                return False, None
        out.extend(b[pos:op[0]])
        out.extend(op[2])
        pos = max(pos, op[1])
    out.extend(b[pos:])
    merged = b"\n".join(out)
    if not tail:
        merged = merged[:-1] if merged.endswith(b"\n") else merged
    return True, merged


def _merge3(host, ours, base, theirs):
    """文本三方合并：git merge-file 为主，报冲突时用零上下文逐行合并复核（只放行两侧改动行范围完全不重叠的）。
    二进制且本侧已偏离基线时保守拒绝。返回 (是否无冲突, 字节, 是否真做了三方合并)。"""
    if ours == base or ours == theirs:
        return True, theirs, False
    if b"\0" in ours or b"\0" in base or b"\0" in theirs:
        return False, None, False
    ok, out = host.git_merge_bytes(ours, base, theirs)
    if ok:
        return True, out, True
    return merge3_lines(base, ours, theirs) + (True,)


def _apply_plain(host, cur, base, new, task_id, name, conflicts, merged_units):
    """产物级三方移植：cur 是组合里的当前条目（bytes／deleted／missing／members）。"""
    def member():
        if task_id not in cur["members"]:
            cur["members"].append(task_id)
    if cur.get("missing"):   # 基线里没有这个文件
        if new is None:
            member()   # 任务删的是一个组合里本来就没有的文件：无事可做
        elif base is None:
            cur.update(bytes=new, missing=False)   # 任务新增
            member()
        else:
            conflicts.append(_conflict("MODIFY_vs_DELETE", name, name, None, bytes_digest(base),
                                       "任务修改了这个文件，而组合里没有它", cur["members"], task=task_id))
        return
    c = None if cur.get("deleted") else cur.get("bytes")
    if c == new:   # 组合里已是这份字节：相同字节去重，保留多归属
        member()
        return
    if new is None:   # 任务删除
        if c is None or c == base:
            cur.update(deleted=True, bytes=None)
            member()
        else:
            conflicts.append(_conflict("DELETE_vs_MODIFY", name, name, bytes_digest(c), bytes_digest(base),
                                       "任务删除了这个文件，而组合里它已被别人改写", cur["members"], task=task_id))
        return
    if cur.get("deleted"):
        conflicts.append(_conflict("MODIFY_vs_DELETE", name, name, None, bytes_digest(base),
                                   "任务修改了这个文件，而组合里它已被别人删除", cur["members"], task=task_id))
        return
    if c == base:
        cur["bytes"] = new
        member()
        return
    if base is None:
        conflicts.append(_conflict("ADD_vs_ADD", name, name, bytes_digest(c), bytes_digest(new),
                                   "两个任务新增了同名文件而内容不同", cur["members"], task=task_id))
        return
    ok, out, _merged = _merge3(host, c, base, new)
    if not ok:
        conflicts.append(_conflict("MODIFY_vs_MODIFY", name, name, bytes_digest(c), bytes_digest(new),
                                   "两边改了同一处（重叠文本）" if not (b"\0" in c or b"\0" in new) else "二进制文件两边都改了",
                                   cur["members"], task=task_id))
        return
    cur["bytes"] = out
    member()
    merged_units.add(name)


def _apply_shards(host, cur, shards_delta, store, task_id, name, conflicts, merged_units):
    shards = cur.setdefault("shards", {})
    for key in sorted(shards_delta):
        e = shards_delta[key]
        c = shards.get(key)
        b = store.get(e["base"]) if e.get("base") else None
        n = store.get(e["new"]) if e.get("new") else None
        if c == n:   # 组合里已是这份字节：相同字节去重，保留多归属
            pass
        elif e["op"] == "delete":
            if c is None or c == b:
                shards.pop(key, None)
            else:
                conflicts.append(_conflict("DELETE_vs_MODIFY", name, key, bytes_digest(c or b""), bytes_digest(b or b""),
                                           "任务删除了这个分片，而组合里它已被别人改写", cur["members"], task=task_id))
                continue
        elif c is None:
            if b is not None:
                conflicts.append(_conflict("MODIFY_vs_DELETE", name, key, None, bytes_digest(b),
                                           "任务修改了这个分片，而组合里它已被别人删除", cur["members"], task=task_id))
                continue
            shards[key] = n
        elif c == b:
            shards[key] = n
        else:
            ok, out, _merged = _merge3(host, c, b or b"", n)
            if not ok:
                conflicts.append(_conflict("MODIFY_vs_MODIFY", name, key, bytes_digest(c), bytes_digest(n),
                                           "两边改了同一分片的同一处（重叠文本）", cur["members"], task=task_id))
                continue
            shards[key] = out
            merged_units.add(name + ":" + key)
        if task_id not in cur["members"]:
            cur["members"].append(task_id)


def _flipped_order(tasks, deps, first, second):
    """tasks（已是拓扑序）的一个与依赖一致的先后：让 first 排到 second 前面，其余尽量保持原先后；first 直接或经传递
    依赖 second 时做不到，返回 None。deps = {任务: 它依赖的同组任务}。"""
    placed, out, rest = set(), [], set(tasks)
    while rest:
        ready = [t for t in tasks if t in rest and deps[t] <= placed]
        pick = next((t for t in (first, *[t for t in ready if t != second], second) if t in ready), None)
        if pick is None or (pick == second and first in rest):
            return None   # 不该发生（成环）；或只剩 second 可放而 first 还在等它：first 依赖 second
        rest.discard(pick)
        placed.add(pick)
        out.append(pick)
    return out


class _MemoHost:
    """顺序重放用的宿主代理：同一组（本侧、基线、对侧）字节的三方合并只真做一次。穷举 24 种先后时，落在同一个
    已应用任务集合上的合并字节完全一样，重复调用占了大头（git merge-file 一次约 16ms）。只在一次顺序歧义检测内有效。"""

    def __init__(self, host):
        self._host, self._cache = host, {}

    def __getattr__(self, name):
        return getattr(self._host, name)

    def git_merge_bytes(self, ours, base, theirs):
        key = (bytes_digest(ours), bytes_digest(base), bytes_digest(theirs))
        if key not in self._cache:
            self._cache[key] = self._host.git_merge_bytes(ours, base, theirs)
        return self._cache[key]


def _consistent_orders(tasks, deps, limit):
    """tasks（已是拓扑序）的全部与依赖一致的先后，最多 limit 个（够数就停）。deps = {任务: 它依赖的同组任务}。"""
    out, chosen, rest = [], [], set(tasks)

    def walk():
        if not rest:
            out.append(list(chosen))
            return len(out) >= limit
        placed = set(tasks) - rest
        for task_id in tasks:
            if task_id in rest and deps[task_id] <= placed:
                rest.discard(task_id)
                chosen.append(task_id)
                stop = walk()
                chosen.pop()
                rest.add(task_id)
                if stop:
                    return True
        return False
    walk()
    return out


def _differ(results):
    """任何两次重放的结果不同（冲突记 None，也算一种结果）。"""
    return len(set(map(canonical, results))) > 1


def _ambiguous_units(host, store, baseline, ordered, merged_units):
    """merged_units 里是本次真做了三方合并的单元（"文件" 或 "文件:分片"）。对每个涉及的文件，把改了它的任务从基线起
    按不同的先后单独重组合、比较结果；任何两次结果不同（含一边冲突）即顺序歧义。先后必须与依赖一致——依赖按全部
    任务算直接与传递（B 依赖 Z、Z 依赖 A 而 Z 根本不改这个文件时，A 同样必须排在 B 前面）。
    与依赖一致的先后不超过 AMBIGUOUS_REPLAY_CAP 种时全部重放，结论是精确的；更多时退一步：先按拓扑序重放，再在
    AMBIGUOUS_REPLAY_CAP 次重放内尽量把每一对互不依赖的任务交换先后各重放一次（超出的任务对不再交换）。
    不取「前几种全排列」：那样靠前的任务之间永远换不到位置；也不取「整个向量倒过来」：有依赖的任务对也被换了位置，
    会把拓扑上不可能出现的先后报成歧义。按对交换挡不住三四个任务联手才出现的先后敏感，所以任务少时一律穷举。"""
    touched = {}
    for unit in merged_units:
        name = unit.split(":")[0]
        touched.setdefault(name, []).append(unit)
    if not touched:
        return []
    revs = dict(ordered)

    def closure(task_id, seen):
        """task_id 直接或经传递依赖的全部任务。"""
        for dep in revs[task_id].get("depends") or {}:
            if dep in revs and dep not in seen:
                seen.add(dep)
                closure(dep, seen)

    ambiguous = []
    memo_host = _MemoHost(host)
    for name, units in sorted(touched.items()):
        tasks = [t for t, rev in ordered if name in rev.get("delta", {})]
        if len(tasks) < 2:
            continue

        def replay(seq):
            single = {name: _baseline_entry(store, baseline, name)} if name in baseline["files"] else {}
            conflicts = []
            for task_id in seq:
                rev = revs[task_id]
                _apply_delta(memo_host, store, single, task_id, {"delta": {name: rev["delta"][name]}, "products": rev.get("products", {})},
                             conflicts, set())
            if conflicts:
                return None
            row = single[name]
            return ("missing" if row.get("missing") else "deleted" if row.get("deleted") else
                    bytes_digest(row["bytes"]) if row["kind"] != "shards" else
                    content_digest(sorted((k, bytes_digest(v)) for k, v in row["shards"].items())))

        deps = {}
        for task_id in tasks:
            seen = set()
            closure(task_id, seen)
            deps[task_id] = seen & set(tasks)
        results, seen = [], set()

        def run(seq):
            key = tuple(seq)
            if key not in seen:
                seen.add(key)
                results.append(replay(seq))

        orders = _consistent_orders(tasks, deps, AMBIGUOUS_REPLAY_CAP + 1)
        if len(orders) <= AMBIGUOUS_REPLAY_CAP:
            for seq in orders:   # 先后总数在上限之内：全部重放，结论是精确的
                run(seq)
        else:
            run(tasks)
            flipped = set()
            for later in range(len(tasks)):
                for earlier in range(later):
                    x, y = tasks[earlier], tasks[later]
                    # 已经发现分歧就不用再换；只是「重放过不止一次」不算（结果相同要接着换下一对）
                    if (x, y) in flipped or _differ(results) or len(seen) >= AMBIGUOUS_REPLAY_CAP:
                        continue
                    seq = _flipped_order(tasks, deps, y, x)   # y 经传递依赖 x 时返回 None：这一对没有可交换的先后
                    if seq is None:
                        continue
                    run(seq)
                    rank = {t: i for i, t in enumerate(seq)}
                    flipped.update((tasks[i], tasks[j]) for i in range(len(tasks)) for j in range(i + 1, len(tasks))
                                   if rank[tasks[j]] < rank[tasks[i]])
        if _differ(results):
            ambiguous.append((name, units[0] if len(units) == 1 else "", tasks))
    return ambiguous


def _baseline_entry(store, baseline, name):
    entry = baseline["files"].get(name)
    if entry is None:
        return {"kind": "plain", "members": [], "missing": True}
    row = {"kind": entry["kind"], "members": [], "deleted": False}
    if entry["kind"] == "shards":
        row["shards"] = {k: store.get(v) for k, v in entry["shards"].items()}
        row["sha"] = entry.get("sha")
        row["baseTable"] = {k: bytes_digest(v) for k, v in sorted(row["shards"].items())}   # 基线自己的分片表（摘要）
    else:
        row["bytes"] = store.get(entry["sha"])
        row["sha"] = entry.get("sha")
    return row


def _apply_delta(host, store, files, task_id, rev, conflicts, merged_units):
    for name in sorted(rev.get("delta", {})):
        d = rev["delta"][name]
        cur = files.get(name)
        if cur is None:   # 基线里没有：由任务新增
            cur = {"kind": d["kind"], "members": [], "missing": True}
            files[name] = cur
        if cur["kind"] == "shards" and d["kind"] == "shards":
            _apply_shards(host, cur, d["shards"], store, task_id, name, conflicts, merged_units)
        elif d["kind"] == "shards":
            if rev.get("products", {}).get(name):
                # 旧版修订带产物级快照：运行目录这个文件是整体封存的 legacy 字节（或别的任务只带来整体字节），按产物三方移植
                _apply_plain(host, cur, store.get(rev["products"][name]["base"]), store.get(rev["products"][name]["new"]),
                             task_id, name, conflicts, merged_units)
            else:
                # 组合里这个文件是整体字节、拿不到分片原文：分片增量没有可验证的合并结果（转换产物只能写「分片重建＋
                # 完整转换验证」过的字节）。如实报这个结局，不把它说成「任务删除了文件」之类的冲突
                raise Hot3Error("UNVERIFIABLE_PRODUCT", "%s 在运行目录里是整体封存的遗留字节（或别的任务只带来整体字节）：分片增量"
                                "没有产物级快照，合并结果拿不出分片原文、过不了转换验证" % name,
                                {"file": name, "legacy": bool(cur.get("legacy"))})
        elif cur["kind"] == "shards" and d["kind"] == "plain":
            conflicts.append(_conflict("GRANULARITY", name, name, bytes_digest(cur.get("bytes")),
                                       d.get("new"), "组合里这个文件按分片管理，而任务只带来整体字节增量（拿不到分片原文）",
                                       cur["members"], task=task_id))
        else:
            _apply_plain(host, cur, store.get(d["base"]) if d.get("base") else None,
                         store.get(d["new"]) if d.get("new") else None, task_id, name, conflicts, merged_units)


def _carry_revision(store, rev, prior, carried):
    """点名范围发布：把活动修订里范围外的条目并进新修订（修订不可变，内容变了就是另一个修订号）。"""
    body = {k: v for k, v in rev.items() if k not in ("rev", "frozenAt", "freezeSeq")}
    body["delta"] = dict(carried, **{k: v for k, v in rev["delta"].items()})
    body["products"] = dict({k: v for k, v in (prior.get("products") or {}).items() if k in carried},
                            **{k: v for k, v in (rev.get("products") or {}).items()})
    body["scope"] = sorted(set(rev.get("scope") or []) | set(carried))
    body["rev"] = revision_name(store, rev["taskId"], body)
    body["frozenAt"] = rev["frozenAt"]
    if rev.get("freezeSeq") is not None:
        body["freezeSeq"] = rev["freezeSeq"]   # 沿用本次冻结的序号：范围外并进来的条目不是另一次冻结
    store.put_rev(body)
    return body


def _project(host, store, comp_files, tool_dir, *, touched, check_syntax=True, node="node",
             prior=None, prior_build=None, runtime_dir=None):
    """把组合后的单元投影成磁盘字节：分片型由固定可信 builder 重建并做 original→artifact 转换验证；单文件
    只对本次动过的做语法检查（没动的字节原样复用基线摘要）。
    分片型「要不要重建」看合并后的分片表：与活动组合里这个文件的分片表逐片相同、构建器也没换，产物就是此刻已经验证过、
    在用的那一份，直接复用它的对象——不重建、不重新验证；分片表回到了基线自己的那一版（停用、撤销、紧急回退）同理，
    复用基线的产物。只看「有没有任务改过这个文件」的话，别人之后的发布、回滚、紧急回退、空操作都要把这个 5MB 的
    产物重建并重新验证一遍（真实规模一次组合多花一两秒）。
    要写盘而盘上还不是这一份时，转换验证挪到这里（锁外）做一次，写盘那一步只做回读比对。"""
    projection = {}
    build = tool_fingerprint(host, tool_dir)
    for name in sorted(comp_files):
        row = comp_files[name]
        if row.get("missing"):
            continue   # 组合里没有这个文件
        if row.get("deleted"):
            projection[name] = {"sha": None, "kind": row["kind"], "shards": None, "members": row["members"], "deleted": True}
            continue
        if row["kind"] == "shards":
            table = {k: bytes_digest(v) for k, v in sorted(row["shards"].items())}
            for key, data in sorted(row["shards"].items()):
                # 多个任务改了同一个分片：三方合并出来的分片字节只在本进程的内存里，从没进过对象库，分片表写的却是它的摘要——
                # 权威清单从此引用一个不存在的对象（--verify CORRUPT；回滚、停用、接管按分片表物化分片时读不到）
                if not store.has(table[key]):
                    store.put(data)
            if name in touched or row.get("sha") is None:
                previous = (prior or {}).get(name) or {}
                if previous.get("kind") == "shards" and previous.get("shards") == table and previous.get("sha") \
                        and (prior_build or {}).get(name) == build.get(name) and store.has(previous["sha"]):
                    row["sha"] = previous["sha"]   # 分片表与构建器都没变：产物就是在用的那一份
                elif row.get("baseTable") == table and row.get("sha") and store.has(row["sha"]):
                    pass   # 各任务的改动相互抵消（停用、撤销、紧急回退把分片表送回基线）：产物就是基线在用的那一版，sha 原样保留
                else:
                    with tempfile.TemporaryDirectory(prefix="zusage-hot3-build-") as tmp_root:
                        for key, data in sorted(row["shards"].items()):
                            dst = Path(tmp_root) / host._BUNDLE_SPECS[name][1] / key
                            dst.parent.mkdir(parents=True, exist_ok=True)
                            dst.write_bytes(data)
                        artifact, err = host.assemble_bundle_from_tree(tmp_root, name, builder_root=tool_dir)
                        if err is not None or artifact is None:
                            raise Hot3Error("VERIFICATION_FAILED", name + " 合并后的分片拼不出产物：" + (err or "构建器没有产出"),
                                            {"file": name})
                        if name in host._VERIFY_PRODUCTS:
                            original = host._derive_original(name, tmp_root, tool_dir)
                            if isinstance(original, str):
                                raise Hot3Error("VERIFICATION_FAILED", name + " 的合并原文派生失败：" + original, {"file": name})
                            state, detail = host._verify_bundle_candidate(name, artifact, tool_dir, verify_original=original)
                            if state != host.VERIFIED_TRANSFORM:
                                raise Hot3Error("VERIFICATION_FAILED", name + " 合并产物的转换验证未通过：" + detail, {"file": name})
                        row["sha"] = store.put(artifact)
            if runtime_dir is not None and row.get("sha") and disk_digest(Path(runtime_dir) / name) != row["sha"]:
                # 这一份要重新写盘而盘上还不是它（回滚、停用、紧急回退把它送回活动组合，或别的任务退栈把它送回基线——
                # 后一种情形它不在 touched 里）：deploy_hot 的写盘闸只放行本进程验过的字节，在这里（锁外）按分片表补验一次，
                # 写盘那一步直接命中缓存。只在锁内补验的话，停用一次要在部署锁里占住整段转换验证
                _verify_product_bytes(host, store, name, store.get(row["sha"]), table, tool_dir)
            projection[name] = {"sha": row["sha"], "kind": "shards", "shards": table, "members": row["members"]}
        else:
            data = row.get("bytes")
            if data is None:
                projection[name] = {"sha": None, "kind": "plain", "shards": None, "members": row["members"]}
            else:
                if name in touched and check_syntax:
                    _syntax_ok(host, name, data, node)
                projection[name] = {"sha": row["sha"] if row.get("sha") and name not in touched else store.put(data),
                                    "kind": "plain", "shards": None, "members": row["members"],
                                    **({"legacy": True} if row.get("legacy") else {})}
    return projection


def _verify_product_bytes(host, store, name, data, shards, tool_dir):
    """给一份已在运行目录里的转换产物字节补上本进程的完整转换验证记录（deploy_hot §12 写盘闸要求）：按它那一代的
    分片表（{分片: 对象摘要}）物化分片树、派生未转换原文、验这份字节。没有分片表（整体封存的遗留字节）验不了，返回 False。"""
    if name not in host._VERIFY_PRODUCTS or not data or not shards:
        return False
    try:
        with tempfile.TemporaryDirectory(prefix="zusage-hot3-reverify-") as tmp_root:
            for key, sha in sorted(shards.items()):
                dst = Path(tmp_root) / host._BUNDLE_SPECS[name][1] / key
                dst.parent.mkdir(parents=True, exist_ok=True)
                dst.write_bytes(store.get(sha))
            original = host._derive_original(name, tmp_root, tool_dir)
            if isinstance(original, str):
                return False
            state, _detail = host._verify_bundle_candidate(name, data, tool_dir, verify_original=original)
    except (Hot3Error, OSError, KeyError):
        return False
    return state == host.VERIFIED_TRANSFORM


def _text(data):
    return data.decode("utf-8", "replace") if data else ""


def _action_labels(data):
    return set(_ACTION_RE.findall(_text(data)))


def _contract_conflicts(host, store, baseline, ordered, projection, touched, registry, runtime_dir):
    """静态契约检查（T09）：文本合并成功不等于候选成立。三样东西合并不出来、只能从组合字节上核对——
    IPC 名：两个任务各自引入同一个新的插件请求动作名（文本可以合得很干净，运行时却只有一个分支会赢）；
    ABI：业务域导出的 abi 与将装配它的监督核不符；资源独占：两个域文件导出同一个 id、或 id 与文件名对不上。
    只读组合字节、不执行任何脚本。"""
    conflicts = []
    touched_by = {}
    for task_id, rev in ordered:
        for name in rev.get("delta", {}):
            touched_by.setdefault(name, []).append(task_id)
    # IPC 名：逐任务取「相对自己分叉点新增的动作名」；基线里已有的不算（同出一源的同一行文本会合成一份）
    introduced = {}
    for task_id, rev in ordered:
        for name, d in sorted(rev.get("delta", {}).items()):
            if not name.endswith((".cjs", ".js")) or d.get("op", "modify") == "delete":
                continue
            if d.get("kind") == "plain":
                pairs = [(d.get("base"), d.get("new"))]
            else:
                pairs = [(e.get("base"), e.get("new")) for e in d["shards"].values() if e.get("op", "modify") != "delete"]
            for base_sha, new_sha in pairs:   # 单文件整体比对；分片型逐分片比对（两个任务各改不同分片、各引入同一个动作名也要拦）
                added = _action_labels(store.get(new_sha)) - _action_labels(store.get(base_sha) if base_sha else None)
                for label in sorted(added):
                    introduced.setdefault(label, {}).setdefault(task_id, set()).add(name)
    for label, by_task in sorted(introduced.items()):
        if len(by_task) < 2:
            continue
        where = sorted({n for names in by_task.values() for n in names})
        conflicts.append(_conflict("IPC_DUPLICATE", "action:" + label, label, ours=where[0], theirs=where[-1],
                                   detail="多个任务各自引入了同一个插件请求动作名（%s），运行时只会有一个分支生效" % "、".join(where),
                                   members=sorted(by_task)))
    # ABI 与 id：按组合后的域文件字节读导出头
    sup_abi = None
    if runtime_dir is not None:
        try:
            text = (Path(runtime_dir) / "main-supervisor.cjs").read_text(encoding="utf-8", errors="replace")
        except OSError:
            text = ""
        found = _SUPERVISOR_ABI_RE.search(text)
        sup_abi = int(found.group(1)) if found else None
    owner = host.domain_owner(registry)
    ids = {}
    for name in sorted(projection):
        if not owner.get(name) or not projection[name].get("sha"):
            continue
        if name not in touched and sup_abi is None:
            continue   # 没动的文件只为了查 id 重复；监督核读不到时没必要读
        found = _DOMAIN_EXPORT_RE.search(_text(store.get(projection[name]["sha"])))
        if not found:
            if name in touched:
                conflicts.append(_conflict("CONTRACT_UNREADABLE", name, name, detail="读不出业务域的导出头（id／abi）", members=[]))
            continue
        dom_id, abi = found.group(1), int(found.group(2))
        ids.setdefault(dom_id, []).append(name)
        if name in touched and sup_abi is not None and abi != sup_abi:
            conflicts.append(_conflict("ABI_MISMATCH", name, dom_id, ours=sup_abi, theirs=abi,
                                       detail="域导出 abi=%d，将装配它的监督核 abi=%d" % (abi, sup_abi),
                                       members=sorted(touched_by.get(name, []))))
        if name in touched and name.startswith("domain-") and name[len("domain-"):-4] != dom_id:
            conflicts.append(_conflict("ID_MISMATCH", name, dom_id, ours=name[len("domain-"):-4], theirs=dom_id,
                                       detail="域导出的 id 与文件名对不上"))
    for dom_id, names in sorted(ids.items()):
        if len(names) > 1:
            conflicts.append(_conflict("RESOURCE_EXCLUSIVE", names[0], dom_id, detail="多个域文件导出同一个 id（资源独占冲突）：" + "、".join(names)))
    return conflicts


# ---------- 分叉点移动（R05） ----------
def _added_lines(base, new):
    """base → new 新增的行（去掉空白行与首尾空白）：上一版贡献「往里加了什么」的逐单元证据。"""
    out = []
    new_lines = (new or b"").splitlines()
    for tag, _i1, _i2, j1, j2 in difflib.SequenceMatcher(None, (base or b"").splitlines(), new_lines, autojunk=False).get_opcodes():
        if tag in ("insert", "replace"):
            out.extend(line.strip().decode("utf-8", "replace") for line in new_lines[j1:j2])
    return [line for line in out if line]


def _contribution_lines(store, rev):
    """{文件: {单元: [新增行]}}：修订相对自己分叉点加进来的内容，单文件按整文件、分片型按分片。"""
    out = {}
    for name, d in sorted(rev.get("delta", {}).items()):
        if d["kind"] == "plain":
            if d.get("op") != "delete":
                out.setdefault(name, {})[name] = _added_lines(store.get(d["base"]) if d.get("base") else None, store.get(d["new"]))
        else:
            units = {}
            for unit, e in sorted(d["shards"].items()):
                if e.get("op") != "delete":
                    units[unit] = _added_lines(store.get(e["base"]) if e.get("base") else None, store.get(e["new"]))
            if units:
                out[name] = units
    return {n: {u: lines for u, lines in units.items() if lines} for n, units in out.items() if any(units.values())}


def _missing_lines(store, comp_files, contributed):
    """候选组合里还缺哪些上一版加过的行：{文件: {单元: [行]}}。全都在才算「贡献已被包含」。"""
    missing = {}
    for name, units in contributed.items():
        row = comp_files.get(name) or {}
        for unit, lines in units.items():
            if row.get("sha") is None and not row.get("shards"):
                missing.setdefault(name, {})[unit] = lines
                continue
            if unit == name and row.get("sha"):
                have = set(line.strip().decode("utf-8", "replace") for line in store.get(row["sha"]).splitlines())
            elif row.get("shards") and unit in row["shards"]:
                have = set(line.strip().decode("utf-8", "replace") for line in store.get(row["shards"][unit]).splitlines())
            else:
                missing.setdefault(name, {})[unit] = lines
                continue
            gone = [line for line in lines if line not in have]
            if gone:
                missing.setdefault(name, {})[unit] = gone[:8]
    return missing


# ---------- 回收（GC） ----------
def list_objects(store):
    """对象目录盘点：{sha: {size, mtime, nlink, symlink, regular}}，外加 (残留临时文件 [路径], 形状不对的条目 [名字])。
    只认 objects/<两位hex>/<64位hex>；临时名是本工具写对象时的同卷临时文件（崩溃留下的），按名字即可证明归属。"""
    objects, stale_tmp, odd = {}, [], []
    root = store.root / "objects"
    if not root.is_dir():
        return objects, stale_tmp, odd
    for entry in sorted(os.scandir(str(root)), key=lambda e: e.name):
        if entry.is_symlink() or not entry.is_dir(follow_symlinks=False) or not re.fullmatch(r"[0-9a-f]{2}", entry.name):
            odd.append(entry.name)
            continue
        for item in sorted(os.scandir(entry.path), key=lambda e: e.name):
            name = item.name
            if re.fullmatch(r"[0-9a-f]{16}\..+\.tmp", name) and item.is_file(follow_symlinks=False) and not item.is_symlink():
                stale_tmp.append(Path(item.path))
                continue
            if not re.fullmatch(r"[0-9a-f]{64}", name):
                odd.append(entry.name + "/" + name)
                continue
            st = os.lstat(item.path)
            objects[name] = {"size": st.st_size if stat.S_ISREG(st.st_mode) else 0, "mtime": st.st_mtime, "nlink": st.st_nlink,
                             "symlink": stat.S_ISLNK(st.st_mode), "regular": stat.S_ISREG(st.st_mode)}
    return objects, stale_tmp, odd


def retained_tx_rows(store, manifest):
    """算根集时要看的事务记录：只有未决的。读不出未决事务的日志抛 CORRUPT（证明不了可达性时一个对象都不删）。"""
    rows = []
    for tx_id in manifest.get("pending") or []:
        row = store.read_tx(tx_id)
        if row is None:
            raise Hot3Error("CORRUPT", "未决事务的日志缺失：" + tx_id)
        rows.append(row)
    return rows


def retained_rev_paths(store):
    """全部修订记录（可撤销链，永久保留）。目录或记录是符号链接即抛 CORRUPT。"""
    paths = []
    base = store.root / "revs"
    if base.is_symlink():
        raise Hot3Error("CORRUPT", "协议目录是符号链接：revs")
    if base.is_dir():
        for path in sorted(base.rglob("*.json")):
            if path.is_symlink():
                raise Hot3Error("CORRUPT", "协议记录是符号链接：" + str(path.relative_to(store.root)))
            paths.append(path)
    return paths


def reachable_objects(store, manifest):
    """根集：权威清单、全部修订、未决事务里出现的一切对象摘要——这些记录里出现过的 64 位十六进制串都算可达
    （宁可多留一条，不靠猜哪条引用已经没用）。终态事务日志与幂等请求不在内：它们只是历史与回放用的报告，钉住对象的话
    每一代的转换产物都永远回收不了。任何一份根记录读不出就抛 CORRUPT：证明不了可达性时一个对象都不删。"""
    refs = set()

    def walk(node):
        if isinstance(node, dict):
            for key, value in node.items():
                walk(key)
                walk(value)
        elif isinstance(node, list):
            for value in node:
                walk(value)
        elif isinstance(node, str) and _SHA_RE.fullmatch(node):
            refs.add(node)

    walk(manifest)
    for path in retained_rev_paths(store):
        row = store.read_json(path)   # 损坏、越界、超大都在这里抛 CORRUPT
        if row is not None:
            walk(row)
    for row in retained_tx_rows(store, manifest):
        walk(row)
    return refs


_REF_KEYS = ("sha", "base", "new", "pre", "post")


def object_refs(node, out=None):
    """精确的对象引用集：记录里键名为 sha／base／new／pre／post 的 64 位摘要，以及 shards 表的值。
    与 reachable_objects（回收用的保守超集：记录里出现过的 64 位串全算）不同，这里只认确实是对象引用的位置——
    verify 要报「缺了哪个对象」，多算一个非对象的摘要就是一条假缺失。"""
    out = set() if out is None else out
    if isinstance(node, dict):
        for key, value in node.items():
            if key in _REF_KEYS and isinstance(value, str) and _SHA_RE.fullmatch(value):
                out.add(value)
            elif key == "shards" and isinstance(value, dict):
                out.update(v for v in value.values() if isinstance(v, str) and _SHA_RE.fullmatch(v))
            else:
                object_refs(value, out)
    elif isinstance(node, list):
        for value in node:
            object_refs(value, out)
    return out


def _unlink_object(path):
    """删一个对象：只读位先清掉（Windows 上只读文件删不了），失败返回说明而不抛。"""
    try:
        try:
            os.chmod(str(path), 0o644)
        except OSError:
            pass
        os.unlink(str(path))
        return None
    except OSError as exc:
        return exc.strerror or str(exc)


_SYNTAX_CHECKED = set()   # 本进程里已经用真语法检查器（node --check / ast）验过的字节摘要：写盘前不再为同一份字节起第二次


def _syntax_ok(host, name, data, node):
    suffix = "".join(Path(name).suffixes) or ".bin"
    fd, tmp = bounded_mkstemp(prefix="hot3-syntax-", suffix=suffix, dir=tempfile.gettempdir())
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
        ok, detail = host.syntax_check(tmp, name, node=node)
    finally:
        _discard_tmp(tmp)
    if not ok:
        raise Hot3Error("VERIFICATION_FAILED", name + " 语法检查未通过：" + detail, {"file": name})
    _SYNTAX_CHECKED.add(bytes_digest(data))


def compose(store, host, baseline, ordered, *, tool_dir, registry=None, runtime_dir=None, check_syntax=True, node="node",
            prior=None, prior_build=None):
    """纯函数：基线 ＋ 有序任务向量 → 组合。逐文件三方移植（ours=组合现状，base=任务分叉点，theirs=任务修订），
    相同字节去重但保留多归属；删除对修改、同名新增、二进制、大小写别名、粒度不符一律记冲突、保守拒绝。
    返回 {"ok", "composition", "conflicts", "checks"}；有冲突或验证不过时 composition 为 None。"""
    registry = registry or {}
    files = {}
    for name, entry in baseline["files"].items():
        row = _baseline_entry(store, baseline, name)
        if entry.get("legacy"):
            row["legacy"] = True
        files[name] = row
    conflicts, merged_units, touched = [], set(), set()
    for task_id, rev in ordered:
        for name in rev.get("delta", {}):
            touched.add(name)
        _apply_delta(host, store, files, task_id, rev, conflicts, merged_units)
    for name, row in files.items():
        if row["kind"] == "shards" and row.get("shards"):
            alias = _case_alias(row["shards"])
            if alias:
                conflicts.append(_conflict("CASE_ALIAS", name, alias[1], alias[0], alias[1], "分片名只有大小写不同",
                                           row["members"]))
    if conflicts:
        return {"ok": False, "composition": None, "conflicts": conflicts, "checks": {}}
    # 顺序歧义：发生过真三方合并的文件，把同层任务按每一种与依赖一致的先后再组合；内容不同即阻断（不赌顺序）
    ambiguous = _ambiguous_units(host, store, baseline, ordered, merged_units)
    if ambiguous:
        return {"ok": False, "composition": None,
                "conflicts": [_conflict("ORDER_AMBIGUOUS", name, unit, detail="同一层任务交换发布顺序会得到不同内容",
                                       members=members) for name, unit, members in ambiguous], "checks": {}}
    checks = {}
    try:
        projection = _project(host, store, files, tool_dir, touched=touched, check_syntax=check_syntax, node=node,
                              prior=prior, prior_build=prior_build, runtime_dir=runtime_dir)
    except Hot3Error as exc:
        return {"ok": False, "composition": None, "conflicts": [], "error": exc, "checks": {"projection": str(exc)}}
    # 转换产物（overlay.js 等六个）只能写「分片重建＋完整转换验证」过的字节（deploy_hot §10／§12）。产物级三方移植
    # （整体封存的遗留字节、外部漂移）拿不出未转换原文，写盘那一步必被拦——与其等写入时回滚，不如在这里明确阻断，
    # 干跑也就如实报出来
    for name in sorted(touched & set(host._VERIFY_PRODUCTS)):
        row = projection.get(name) or {}
        if row.get("sha") and row.get("kind") != "shards":
            raise Hot3Error("UNVERIFIABLE_PRODUCT", "%s 在运行目录里是整体字节，合并结果没有分片原文、过不了转换验证" % name,
                            {"file": name, "legacy": bool(row.get("legacy"))})
    fault("compose", "projected", runtime_dir)   # 投影刚定下各文件的对象摘要、还没按摘要回读：并发测试在这两步之间插别的提交
    # 闭包与整组：按组合字节审计（不读盘），域组内有文件被删除即整组不可装配
    overrides = {}
    for name, row in projection.items():
        if row["sha"]:
            overrides[name] = store.get(row["sha"])
    if runtime_dir is not None:
        missing = host.audit_runtime_closure(runtime_dir, overrides=overrides)
        if missing:
            return {"ok": False, "composition": None,
                    "conflicts": [_conflict("CLOSURE", where, what, detail=why) for where, what, why in missing],
                    "checks": {"closure": [list(gap) for gap in missing]}}
    # 静态契约（T09）：IPC 名、ABI、域 id 独占——文本合得下去也要在这里拒绝
    contracts = _contract_conflicts(host, store, baseline, ordered, projection, touched, registry, runtime_dir)
    if contracts:
        return {"ok": False, "composition": None, "conflicts": contracts,
                "checks": {"contracts": sorted({c["kind"] for c in contracts})}}
    owner = host.domain_owner(registry)
    for group, members in sorted(registry.items()):
        if any(owner.get(n) == group for n in touched) or any(n in touched for n in members):
            if any(projection.get(n, {}).get("deleted") or projection.get(n, {}).get("sha") is None for n in members):
                return {"ok": False, "composition": None,
                        "conflicts": [_conflict("GROUP_INCOMPLETE", n, group, detail="业务域整组不完整") for n in members
                                      if projection.get(n, {}).get("sha") is None],
                        "checks": {}}
    # build（builder 字节与验证器材指纹）随组合记录但不进摘要：摘要只认内容与向量，重建判定与缓存键另带它
    composition = {"baseline": baseline["digest"], "order": [t for t, _r in ordered],
                   "tasks": {t: r["rev"] for t, r in ordered}, "files": projection,
                   "build": dict(tool_fingerprint(host, tool_dir), abi=ABI)}
    composition["vectorDigest"], composition["contentDigest"] = composition_digests(composition)
    return {"ok": True, "composition": composition, "conflicts": [], "checks": checks}


def topo_order(revs):
    """稳定拓扑排序：依赖在前，同层按 taskId。成环抛 CONFLICT。revs = {taskId: rev}。"""
    ids = sorted(revs)
    deps = {t: sorted(k for k in (revs[t].get("depends") or {}) if k in revs) for t in ids}
    order, done, visiting = [], set(), set()

    def visit(t):
        if t in done:
            return
        if t in visiting:
            raise Hot3Error("CONFLICT", "任务依赖成环：" + " -> ".join(sorted(visiting | {t})[:6]), {"cycle": sorted(visiting)})
        visiting.add(t)
        for dep in deps[t]:
            visit(dep)
        visiting.discard(t)
        done.add(t)
        order.append(t)
    for t in ids:
        visit(t)
    return order


EXTERNAL_TASK = hashlib.sha256(b"zusage-hot3-external").hexdigest()[:32]   # 「外部字节」在向量里的位置：已接受的漂移
EXTERNAL_IDENTITY = {"repoId": None, "gitdirId": None, "path": None, "label": "external", "branch": "(accepted drift)"}


def _fork_before(host, tool_dir, older, newer):
    """分叉点 older 是不是 newer 的祖先。git 可达关系在进程内记一次；证明不了（不同克隆、不是有效提交）就是 False。"""
    key = (older, newer)
    if key not in _FORK_ORDER:
        _FORK_ORDER[key] = bool(host.git_is_ancestor(tool_dir, older, newer)) if hasattr(host, "git_is_ancestor") else False
        if len(_FORK_ORDER) > 4096:
            _FORK_ORDER.clear()
    return _FORK_ORDER[key]


_OWN_START = {}


def own_start():
    """本进程的启动时刻（事务日志里所有者的 startedAt）。一个进程只问一次 ps；取锁之前先调一次把它 warm 好，锁内不再起子进程。"""
    pid = os.getpid()
    if pid not in _OWN_START:
        _OWN_START[pid] = _process_started(pid)
    return _OWN_START[pid]


def owner_entry():
    """事务的所有者条目：进程、会话随机数、进程启动时刻，以及这个时刻按哪个时区取的（owner_alive 比对时两边用同一种文字）。
    登记新事务与接管旧事务两处都从这里取。"""
    entry = dict(session_id(), startedAt=own_start())
    if START_ZONE is not None:
        entry["startedZone"] = START_ZONE
    return entry


def needs_of(revs):
    """任务 → 它（传递）依赖的任务，只算在向量里的。"""
    needs = {}
    for t in revs:
        seen, frontier = set(), list((revs[t].get("depends") or {}))
        while frontier:
            cur = frontier.pop()
            if cur in revs and cur not in seen:
                seen.add(cur)
                frontier.extend(revs[cur].get("depends") or {})
        needs[t] = seen
    return needs


def ordered_revs(revs, host=None, tool_dir=None):
    """稳定拓扑序；「外部字节」这一方永远排在最后（它的修订以接受当时、其余任务都组合完的字节为基）。
    没有依赖关系的任务之间，分叉点的包含关系优先于任务号：B 从「已经包含 A 的提交」的主干出发，B 的增量以含 A 改动的
    字节为基，排在 A 之后才三方移植得进去。只按任务号的话，任务号是随机 UUID，一半的组合会把这种发布误报成
    MODIFY_vs_MODIFY（照提示停掉 A 再发，还会得到丢掉 A 贡献的内容）。有依赖关系的任务对不动：依赖方永远在被依赖方之后，
    哪怕它的分叉点更老。挪动也不越过自己依赖的任务——夹在中间的第三个任务可以和被越过的那个没有直接依赖关系，
    挪过去之后依赖方就排到了被依赖方前面，三方移植以错误的字节为基，得到假冲突。"""
    rows = [(t, revs[t]) for t in topo_order(revs)]
    bases = {t: ((revs[t].get("fork") or {}).get("base")) for t in revs}
    needs = needs_of(revs)
    if host is not None and tool_dir is not None:
        for _pass in range(len(rows)):   # 冒泡到不动为止；任务数是个位数
            moved = False
            for i in range(len(rows)):
                for j in range(i + 1, len(rows)):
                    later, earlier = rows[j][0], rows[i][0]   # 排在后面的 later 分叉点更老：该挪到前面的 earlier 之前
                    if later == EXTERNAL_TASK or earlier == EXTERNAL_TASK \
                            or not bases.get(later) or not bases.get(earlier) or bases[later] == bases[earlier]:
                        continue
                    if _fork_before(host, tool_dir, bases[later], bases[earlier]) \
                            and not needs[later].intersection(row[0] for row in rows[i:j]):
                        rows.insert(i, rows.pop(j))
                        moved = True
            if not moved:
                break
    rows.sort(key=lambda row: row[0] == EXTERNAL_TASK)   # 稳定排序：其余任务的先后不变
    return rows


def _identity_verdict(row, ident):
    """这棵工作树能不能继续用已登记任务的 UUID。返回 None（可以）或拒绝原因（clone／copy）。
    能用：同一个私有 gitdir（移动、仓库目录搬家后 repair、分支改名），或登记的工作目录已经不在（原树被移走／删了）。
    拒绝：UUID 属于另一个克隆而原工作目录还在（整棵克隆被复制）；同一个私有 gitdir 而原工作目录还在原地
    （原树没动，本树是它的一份复制）。"""
    if not row.get("repoId"):
        return None   # 旧版清单没记身份：无从核对
    old_path, old_gitdir = row.get("path"), row.get("gitdirId")
    original_still_there = isinstance(old_path, str) and old_path != ident.get("path") and os.path.isdir(old_path)
    if old_gitdir and old_gitdir == ident.get("gitdirId"):
        if original_still_there:
            occupant = task_identity(old_path)   # 原路径上现在是谁
            if occupant is None or occupant.get("gitdirId") == old_gitdir:
                return "copy"   # 读不出身份时保守当作原树还在
        return None
    if row["repoId"] != ident.get("repoId"):
        return "clone" if original_still_there else None   # 原目录已不在：克隆目录搬家后 repair，这棵树接手
    return "copy" if original_still_there else None


def _reject_identity_conflict(row, ident):
    verdict = _identity_verdict(row, ident)
    recorded = Path(str(row.get("path") or "")).name
    if verdict == "clone":
        raise Hot3Error("DUPLICATE_UUID", "任务 UUID 已属于另一个克隆：%s（登记在 %s）；仓库目录搬家后先 git worktree repair"
                        % (ident["label"], recorded), {"label": ident["label"], "recorded": recorded})
    if verdict == "copy":
        raise Hot3Error("DUPLICATE_UUID", "任务 UUID 已被另一个工作目录使用（复制了工作树）：%s" % ident["label"],
                        {"label": ident["label"], "recorded": recorded})


class Coordinator:
    """组合协议的协调器：冻结 → 组合 → 事务（锁内读集校验、预留、写入与发布）→ 锁外取证 → 复核提交。
    host 是 deploy_hot 模块（复用它的分片读取、构建、转换验证、语法、闭包审计、原子写入与取证），本类不重复
    实现这些；tool_dir 是跑着本工具的工作树——只有它的构建器与验证器会被执行。"""

    def __init__(self, host, runtime_dir, *, tool_dir=None, log=None, node="node", check=None, evidence=None,
                 pids=None, alive=None, port=9229, wait=90, theme_root=None):
        self.host = host
        self.theme_root = Path(os.path.abspath(os.fspath(theme_root))) if theme_root else None
        self.runtime = Path(os.path.abspath(os.fspath(runtime_dir)))
        self.tool_dir = Path(os.path.abspath(os.fspath(tool_dir or host.ROOT)))
        self.log = log or (lambda *_a, **_k: None)
        self.node = node
        self.check = check
        self.evidence = evidence
        self.pids = pids
        self.alive = alive
        self.port = port
        self.wait = wait
        self.timings = {}
        self._cap_checked = set()   # 保留上限闸每次协调器生命周期只过一次（重试不再反复盘点）（全部只读）
        self._no_probe = False      # 接管在部署锁内提交：这一趟取证不连调试端口
    def _store(self, dry_run=False):
        return Store(self.runtime, memory=({} if dry_run else None))

    def _registry(self):
        return self.host._domain_groups(self.runtime) or {}

    def _live(self):
        return self.host.live_supervisor(self.runtime, self.alive)

    def _check_target(self, manifest):
        actual = target_identity(self.runtime)
        if manifest.get("targetId") != actual:
            raise Hot3Error("TARGET_MOVED", "运行目录被移动或复制过：权威清单里的 targetId 与当前真实路径对不上，拒绝写入",
                            {"expected": manifest.get("targetId"), "actual": actual},
                            "运行目录移动后要在新位置重新 --migrate；或把它移回原路径。")

    def _scope(self, files, registry):
        """冻结范围：显式点名（业务域文件自动补齐全组）或缺省全部热文件与业务域文件。冷文件与可信同步面
        只报告、不进范围。返回 (热文件, 只报告的文件)。"""
        host = self.host
        names = list(files) if files else list(host.HOT_FILES) + list(host.DOMAIN_FILES)
        unknown = [n for n in names if n not in host.DEPLOYABLE_FILES]
        if unknown:
            raise Hot3Error("ABORTED", "不是可部署的文件：" + " ".join(unknown))
        cold = [n for n in names if n in host.COLD_FILES or n in host.SYNC_ONLY_FILES
                or n in host.PLUGIN_COLD_FILES or n in host.PLUGIN_VIEW_FILES]
        hot = [n for n in names if n not in cold]
        owner = host.domain_owner(registry)
        for name in list(hot):
            if owner.get(name):
                hot.extend(n for n in registry[owner[name]] if n not in hot)
        return sorted(set(hot)), sorted(set(cold))

    def _task_view(self, task_id, row):
        """报告里的任务引用：短号＋标签＋修订，不带绝对路径之外的任何东西（路径只显示目录名）。"""
        return {"taskId": task_id, "short": task_id[:8], "label": row.get("label"), "branch": row.get("branch"),
                "state": row.get("state"), "rev": row.get("rev"), "previous": row.get("previous"),
                "candidate": row.get("candidate")}

    def _base_view(self, manifest):
        comp = manifest["composition"]
        return {"generation": manifest["generation"], "vectorDigest": comp["vectorDigest"],
                "contentDigest": comp["contentDigest"], "baseline": manifest["baseline"]["digest"],
                "tasks": {t: r for t, r in sorted(comp["tasks"].items())}}

    # ---------- 任务登记与身份核验
    def _register(self, manifest, ident):
        """登记或核对任务：移动（路径变了、UUID 没变）只更新显示路径；复制／不同克隆拿同一个 UUID 一律拒绝；
        同名重建（gitdir 变了）是另一个任务，旧任务不被接管。判据见 _identity_verdict（锁外预检与锁内复核同一条）。
        返回清单里的任务条目（原地更新）。"""
        tasks = manifest["tasks"]
        row = tasks.get(ident["taskId"])
        now = time.time()
        if row is None:
            row = {"state": "active", "rev": None, "previous": None, "candidate": None, "createdAt": now}
            tasks[ident["taskId"]] = row
        _reject_identity_conflict(row, ident)
        if row.get("path") and row["path"] != ident["path"]:
            row["movedAt"] = now
        if row.get("gitdirId") and row["gitdirId"] != ident["gitdirId"]:
            row["rebuiltAt"] = now   # gitdir 变了而 UUID 文件还在：私有 gitdir 被改名（git worktree move/repair）
        row.update(repoId=ident["repoId"], gitdirId=ident["gitdirId"], path=ident["path"], label=ident["label"],
                   branch=ident["branch"], updatedAt=now)
        return row

    @staticmethod
    def _identity_fields(ident):
        return {"repoId": ident["repoId"], "gitdirId": ident["gitdirId"], "path": ident["path"], "label": ident["label"],
                "branch": ident["branch"]}

    def _resolve_task(self, manifest, ref):
        """任务引用：短号（前缀）、标签（目录名）或 self（本工具所在树）。唯一才算解析成功；同名标签有几个任务时
        只认工作目录还在的那个（目录已删除的旧任务不抢标签），还不唯一就点名各个短号。"""
        ref = (ref or "self").strip()
        ident = None
        if ref == "self":
            ident = task_identity(self.tool_dir)
            if not ident:
                if task_identity(self.tool_dir, transient=True) is not None:   # 是 Git 工作树，只是还没有任务 UUID
                    raise Hot3Error("UNREGISTERED", "本树还没有登记为任务（私有 gitdir 里还没有任务 UUID）：先成功发布一次，"
                                             "才有可撤销／停用的修订")
                raise Hot3Error("UNREGISTERED", "本工具所在目录不是 Git 工作树，无法定位任务；请用任务短号或标签")
            ref = ident["taskId"]
        tasks = manifest["tasks"]
        hits = [tid for tid in tasks if tid.startswith(ref)] or \
            [tid for tid, row in tasks.items() if row.get("label") == ref]
        if len(hits) > 1:
            me = task_identity(self.tool_dir) or {}
            exact = [tid for tid in hits if me.get("taskId") == tid]
            same_dir = [tid for tid in hits if me.get("gitdirId") and tasks[tid].get("gitdirId") == me["gitdirId"]]
            if len(exact) == 1:
                hits = exact   # 其中一个就是本工具所在的工作树：从它里面按标签点名，指的就是它自己（同名重建后按任务号认，不按目录）
            elif len(same_dir) == 1:
                hits = same_dir
            else:
                alive = [tid for tid in hits if isinstance(tasks[tid].get("path"), str) and os.path.isdir(tasks[tid]["path"])]
                if len(alive) == 1:
                    hits = alive
        if len(hits) != 1:
            if not hits and ident is not None and ref == ident["taskId"]:
                raise Hot3Error("UNREGISTERED", "本树还没有登记为任务：先成功发布一次，才有可撤销／停用的修订")
            rows = [{"task": tid[:8], "label": tasks[tid].get("label"),
                     "dirExists": isinstance(tasks[tid].get("path"), str) and os.path.isdir(tasks[tid]["path"])}
                    for tid in sorted(hits, key=lambda tid: (not os.path.isdir(str(tasks[tid].get("path"))), tid))]
            raise Hot3Error("ABORTED", "任务引用 %r 解析到 %d 个任务%s；用 --status 查看任务短号与标签，按短号点名"
                            % (ref, len(hits), "（同名标签：目录还在的优先，其余是已删除工作树的旧任务）" if len(hits) > 1 else ""),
                            {"matches": hits[:8], "candidates": rows[:8]})
        return hits[0], tasks[hits[0]]

    def _dependents(self, store, manifest, task_id, rev):
        """依赖 task@rev 的活动任务及其传递闭包（最小阻断链）。"""
        chain, frontier, seen = [], [(task_id, rev)], set()
        while frontier:
            dep_id, dep_rev = frontier.pop(0)
            for other_id, row in sorted(manifest["tasks"].items()):
                if other_id in seen or row.get("state") != "active":
                    continue
                needs = (store.read_rev(other_id, row["rev"]).get("depends") or {}) if row.get("rev") else {}
                if dep_rev is not None and dep_id in needs and needs[dep_id] == dep_rev:
                    seen.add(other_id)
                    chain.append({"task": other_id, "rev": row["rev"], "needs": dep_id, "needsRev": dep_rev})
                    frontier.append((other_id, row["rev"]))
        return chain

    # ---------- 采纳（迁移）
    def adopt(self, work_dir, *, reason, dry_run=False, baseline_commit=None):
        """把现有运行目录纳入协议。基线按一个固定提交逐文件核对：运行目录字节等于该提交的就按提交内容建基线
        （分片型带分片，之后可按分片三方移植）；不等于的（含遗留 union、外部热修、领先字节）整体封存为 legacy
        基线并标「不可独立撤销」——不猜分。干跑只出 shadow 盘点，不落任何文件。"""
        host = self.host
        store = self._store(dry_run)
        if store.load() is not None:
            raise Hot3Error("ABORTED", "活动层已存在，不能重复采纳")
        fork = baseline_commit or host.git_fork_base(work_dir)
        if not fork:
            raise Hot3Error("ABORTED", "取不到基线提交：请在 Git 工作树里执行或用 --baseline <提交>")
        registry = self._registry()
        names, cold = self._scope(None, registry)
        origin = host.read_origin(self.runtime)
        files, sealed, rows = {}, [], []
        for name in names:
            disk = host.read_bytes(self.runtime / name)
            if disk is None:
                continue   # 没装的文件不进基线
            spec = host._BUNDLE_SPECS.get(name)
            entry = None
            if spec is not None:
                parts = host.git_tree_parts(work_dir, fork, spec[1]) or {}
                if parts:
                    try:
                        built = _build_from_shards(host, name, parts, self.tool_dir)
                    except Hot3Error:
                        built = None
                    if built is not None and built == disk:
                        entry = {"kind": "shards", "sha": store.put(built),
                                 "shards": {k: store.put(v) for k, v in sorted(parts.items())}, "legacy": False}
            if entry is None:
                blob = host.git_show_blob(work_dir, fork, host.source_rel(name))
                if spec is None and blob is not None and blob == disk:
                    entry = {"kind": "plain", "sha": store.put(disk), "shards": None, "legacy": False}
            if entry is None:
                entry = {"kind": "plain", "sha": store.put(disk), "shards": None, "legacy": True}
                sealed.append(name)
            files[name] = entry
            holders = sorted(Path(wt).name for wt, row in origin.items() if isinstance(row, dict)
                             and isinstance(row.get("files"), dict) and isinstance(row["files"].get(name), dict)
                             and row["files"][name].get("sha256") == entry["sha"])
            rows.append({"name": name, "kind": entry["kind"], "legacy": entry["legacy"], "originHolders": holders})
        baseline = {"digest": content_digest({"files": files}), "commit": fork, "files": files,
                    "sealed": sealed, "originLedger": sorted(Path(wt).name for wt in origin)}
        shadow = {"baseline": {"commit": fork, "digest": baseline["digest"]}, "files": rows, "sealed": sealed,
                  "cold": cold, "dryRun": dry_run}
        if dry_run:
            return result("NO_CHANGE", "shadow 盘点完成（干跑不落盘）：%d 个文件，其中 %d 个封存为 legacy（不可独立撤销）"
                          % (len(files), len(sealed)), recovery=shadow)
        comp = {"baseline": baseline["digest"], "order": [], "tasks": {},
                "files": {n: {"sha": e["sha"], "kind": e["kind"], "shards": e.get("shards"), "members": [], "legacy": e["legacy"]}
                          for n, e in sorted(files.items())},
                "build": dict(tool_fingerprint(host, self.tool_dir), abi=ABI)}
        comp["vectorDigest"], comp["contentDigest"] = composition_digests(comp)
        manifest = {"schema": SCHEMA, "targetId": target_identity(self.runtime), "generation": 0, "baseline": baseline,
                    "composition": comp, "previousGood": None, "trusted": [], "tasks": {}, "head": None, "pending": [],
                    "revMarkers": True,   # 新采纳的层从一开始就有修订生效标记账
                    "epochs": {}, "createdAt": time.time(), "updatedAt": time.time(), "reason": reason}
        with contextlib.ExitStack() as stack:
            stack.enter_context(host.deploy_lock(self.runtime, timeout=30.0))
            if store.load() is not None:
                raise Hot3Error("ABORTED", "活动层已存在，不能重复采纳")
            store.save(manifest)
        self.log("已采纳    基线 %s：%d 个文件，其中 %d 个封存为 legacy（不可独立撤销）" % (fork[:10], len(files), len(sealed)))
        return result("ACTIVE", "活动层已建立", base=self._base_view(manifest), composition=_comp_view(comp),
                      recovery=shadow)

    # ---------- 用户数据与主题引用（只读：部署工具从不改写配置与主题状态）
    def user_state(self):
        """用户主动数据的快照摘要：运行目录 config.json 的内容摘要、主题存储里当前生效的主题锁（主题 id、版本、
        锁摘要、各包的对象摘要——都是主题存储装包时验过的对象）。只读；没有给主题根或读不到就留空。"""
        state = {"config": None, "theme": None}
        try:
            state["config"] = bytes_digest((self.runtime / "config.json").read_bytes())
        except OSError:
            pass
        if self.theme_root is not None:
            try:
                doc = json.loads((self.theme_root / "theme-config.json").read_text(encoding="utf-8"))
                lock = doc.get("lock") if isinstance(doc, dict) else None
                state["theme"] = ({"activeThemeId": doc.get("activeThemeId"), "revision": doc.get("revision"),
                                   "lock": {"themeId": lock.get("themeId"), "version": lock.get("version"), "digest": lock.get("digest"),
                                            "packages": [{"id": p.get("id"), "version": p.get("version"), "rawSha256": p.get("rawSha256")}
                                                         for p in (lock.get("packages") or []) if isinstance(p, dict)]}}
                                  if isinstance(lock, dict) else {"activeThemeId": doc.get("activeThemeId"), "revision": doc.get("revision"), "lock": None})
            except (OSError, ValueError, AttributeError):
                pass
        return state

    @staticmethod
    def _user_state_view(before, now):
        """撤销／停用时的对账：用户数据在这期间变过就如实报「变过、已保留」，部署工具一个字节都不往回写。"""
        if before is None:
            return {"tracked": False}
        return {"tracked": True, "configChangedSinceDeploy": before.get("config") != now.get("config"),
                "themeChangedSinceDeploy": (before.get("theme") or {}).get("lock") != (now.get("theme") or {}).get("lock")
                or (before.get("theme") or {}).get("activeThemeId") != (now.get("theme") or {}).get("activeThemeId"),
                "action": "preserved", "theme": now.get("theme")}

    def _tx_for_rev(self, task_id, rev):
        """把某个修订激活进组合的那笔已提交事务（按事务日志找，取最新一笔）。"""
        best = None
        try:
            for path in sorted((self.runtime / ".main-gen" / "hot3" / "tx").glob("tx-*.json"), key=lambda p: p.stat().st_mtime):
                try:
                    tx = json.loads(path.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    continue
                if tx.get("outcome") == "COMMITTED" and (tx.get("vectorChange") or {}).get(task_id, {}).get("rev") == rev:
                    best = tx
        except OSError:
            return None
        return best

    # ---------- 读集与未决事务
    def _kept_baseline(self, cur, name, disk):
        """基线文件被某个任务删除后协议不删盘（留给可信同步）：盘上是基线字节、或是删除那一刻留在盘上的那一版
        （权威清单 kept 表，删除前任务自己改过的字节）都是协议自己留的，不算外部写入。别的字节照旧受保护。"""
        if disk is None:
            return False
        return disk in ((cur["baseline"]["files"].get(name) or {}).get("sha"), (cur.get("kept") or {}).get(name))

    def _read_set(self, cur, comp, accept_drift=()):
        """锁内磁盘读集：每个组合文件的现状必须等于活动组合或候选的字节。别的一律是外部写入——受保护、阻断。"""
        active = cur["composition"]["files"]
        drift = []
        for name in sorted(comp["files"]):
            disk = disk_digest(self.runtime / name)
            want = {active.get(name, {}).get("sha"), comp["files"][name].get("sha")}
            if disk in want or (disk is None and None in want):
                continue
            if (comp["files"][name].get("deleted") or active.get(name, {}).get("deleted")) and self._kept_baseline(cur, name, disk):
                continue
            drift.append({"name": name, "expected": sorted(x for x in want if x), "actual": disk})
        # 随贡献退栈、这次要从盘上移除的任务新增文件：盘上必须还是活动组合的那一份。被别人改过就受保护、不动它
        for name in sorted(active):
            if name in comp["files"] or active[name].get("deleted") or name in cur["baseline"]["files"]:
                continue
            disk = disk_digest(self.runtime / name)
            if disk is not None and disk != active[name].get("sha"):
                drift.append({"name": name, "expected": [active[name].get("sha")], "actual": disk, "retiring": True})
        unknown = [d for d in drift if d["name"] not in set(accept_drift)]
        if unknown:
            raise Hot3Error("EXTERNAL_WRITE", "运行目录里有不属于任何已知写方的字节（外部热修／旧工具覆盖／整包更新），"
                                              "没有写入任何文件", {"drift": unknown})
        # 要动盘的文件此刻是符号链接（指向用户自己的文件）：不写穿它，也不悄悄把链接换成普通文件——按受保护拒绝（T10）
        links = []
        for name in sorted(comp["files"]):
            target = self.runtime / name
            if not comp["files"][name].get("deleted") and os.path.lexists(str(target)) and os.path.islink(str(target)) \
                    and disk_digest(target) != comp["files"][name].get("sha"):
                links.append({"name": name, "target": os.readlink(str(target))})
        if links:
            raise Hot3Error("PROTECTED", "运行目录里要写入的文件是符号链接，没有写入任何文件", {"links": links})
        return drift

    def _pending_gate(self, store, cur):
        """初版单实例一次一个激活：别的会话的在途事务报 PENDING_TX（调用方在锁外等）；所有者已不在的按日志接管恢复。"""
        me = session_id()
        for tx_id in list(cur["pending"]):
            tx = store.read_tx(tx_id)
            if tx is None:
                raise Hot3Error("RECOVERY_REQUIRED", "未决事务的日志缺失：" + tx_id, {"tx": tx_id})
            if not same_session(tx.get("owner"), me) and owner_alive(tx.get("owner"), self.alive):
                # 所有者进程还在就等它（取证可能要几十秒）：不接管活着的所有者。日志里的租约只是留痕，不参与这个判定。
                # 带了等待窗就在锁外等它到终态、再按新基线重算；--wait 0 没有等待窗，如实报 PENDING_TX
                if self.wait > 0:
                    raise _Wait(0.5)
                raise Hot3Error("PENDING_TX", "事务 %s 仍在途（所有者 PID %s），这次没有写入任何文件"
                                % (tx_id, (tx.get("owner") or {}).get("pid")), {"tx": tx_id})
            if tx.get("outcome") == "RECOVERY_REQUIRED":
                done = self._takeover(store, cur, tx)   # 曾经「对不上号」：盘上现状可能已被人工处理过，按此刻重新判定
            elif tx.get("outcome"):
                done = self._finish_committed(store, cur, tx)   # 终态已落、权威清单还没跟上（提交写到一半）：按事务日志补上
            else:
                done = self._takeover(store, cur, tx)
            self._settle_recovered(store, done)
            fresh = store.load()   # 接管会改写权威清单（提交或回滚）：拿最新的接着判
            cur.clear()
            cur.update(fresh)
            if tx_id in cur["pending"]:
                raise Hot3Error("RECOVERY_REQUIRED", "事务 %s 的日志与磁盘现状对不上、没有自动改写：按 --status 的清单人工核对后 --recover"
                                % tx_id, {"tx": tx_id})

    def _ready_epoch(self, group):
        try:
            data = json.loads((self.runtime / ".main-gen" / "ready" / (group + ".json")).read_text(encoding="utf-8"))
            epoch = data.get("epoch")
            return epoch if _is_int(epoch, 1) else 0
        except (OSError, ValueError, AttributeError):
            return 0

    def _next_epoch(self, cur, group):
        """每组 epoch = 持久高水位、监督核已生效值、盘上未消费清单三者取大 + 1。不看时钟，同毫秒与倒退都严增。"""
        high = max(int((cur.get("epochs") or {}).get(group) or 0),
                   _gen_epoch(read_gen_evidence(self.runtime) or {}, group) or 0, self._ready_epoch(group))
        return high + 1

    def _reserve(self, store, cur, comp, meta, groups, vector_change, request=None, intent=None):
        """持久预留事务号、fencing token 与各组 epoch：先落未决记录与高水位，再动磁盘。
        带 requestId 的请求在这里先落请求声明（记下事务号）、再写事务日志：请求身份与事务号在第一次动盘之前绑定，
        之后无论在哪一步崩溃，重试都认得出「这个请求已经有事务了」。意图（操作发起时各受影响任务的状态）随日志
        留痕，接管者与事后取证看得到这次操作核对过什么。"""
        tx_id = "tx-" + secrets.token_hex(12)
        epochs = dict(cur.get("epochs") or {})
        reserved = {}
        for group in sorted(groups):
            reserved[group] = epochs[group] = self._next_epoch(cur, group)
        tx = {"schema": SCHEMA, "txId": tx_id, "taskId": meta.get("taskId"),
              "requestId": (request or {}).get("requestId"),
              "requestKey": (request or {}).get("requestKey"), "requestFingerprint": (request or {}).get("fingerprint"),
              "reason": meta.get("reason"), "kind": meta["kind"], "subject": meta.get("subject"),
              "freezeSeq": meta.get("freezeSeq"), "resultExtra": meta.get("resultExtra"), "intent": intent,
              "owner": owner_entry(),
              "fence": secrets.token_hex(8), "leaseUntil": time.time() + LEASE_S,
              "base": {"generation": cur["generation"], "vectorDigest": cur["composition"]["vectorDigest"],
                       "contentDigest": cur["composition"]["contentDigest"]},
              "composition": comp, "vectorChange": vector_change, "epochs": reserved,
              "readSet": {name: disk_digest(self.runtime / name) for name in sorted(comp["files"])},
              "phases": [{"phase": "PREPARED", "at": time.time(), "session": session_id(), "fence": None}],
              "writes": [], "ready": [], "deferredRemoval": [], "evidence": None, "outcome": None}
        cur["epochs"] = epochs
        cur["pending"] = list(cur["pending"]) + [tx_id]
        cur["updatedAt"] = time.time()
        fault("reserve", "before", self.runtime)
        if request is not None:
            record = dict(request, owner=tx["owner"], txId=tx_id, state="RESERVED", at=time.time(), result=None, committedAt=None)
            fault("request", "before", self.runtime)
            if not store.claim_request(request["requestKey"], record):
                store.write_request(record)   # 上一次尝试没有留下任何成果（已按前镜像回滚）：声明换成这一次的
            fault("request", "after", self.runtime)
        fault("txlog", "before", self.runtime)
        store.write_tx(tx)
        fault("txlog", "after", self.runtime)
        if request is not None:
            # 事务日志已经落盘：声明里记一笔。之后日志不见了就不是「从没执行」，而是日志丢了——重试按无从确认处理。
            # 这一笔写不成不影响协议（退回只靠日志在不在来判），代价只是日志丢了之后分不出这两种情况
            try:
                store.write_request(dict(record, logged=True))
            except OSError as exc:
                self.log("请求 %s 的声明没有补上「日志已写」（%s）" % (request.get("requestId"), exc))
        store.save(cur)
        fault("reserve", "after", self.runtime)
        return tx

    def _phase(self, tx, name):
        tx["phases"].append({"phase": name, "at": time.time(), "session": session_id(), "fence": tx.get("fence")})

    def _check_file(self, path, name):
        if name in self.host.PLUGIN_VIEW_FILES:
            return True, ""
        if self.check is not None:
            return self.check(path, name)
        return self.host.syntax_check(path, name, node=self.node)

    def _write_check(self, step):
        """协议路径的写盘前检查。六个转换产物（_VERIFY_PRODUCTS）的这份字节在组合时已由可信构建器重建并完整验证（语法在内），
        验证账里有记录——install_file 随后的 _install_gate 核对的就是它。这里只需确认临时文件回读与要部署的字节逐字节相等，
        不再为它起一次 node --check：overlay.js 一次约 60–80ms，正落在渲染端「落盘 → 生效」的关键路径上（隔离实例直测）。
        账里没有记录的产物、非产物文件，照旧做语法检查（没有记录的随后也会被 _install_gate 拦下）。"""
        name, work = step["name"], step["work"]
        host = self.host

        default_checker = self.check is None or self.check is host.syntax_check   # 没有换过检查器：组合时那次就是同一种检查

        def check(path, checked):
            if work is not None and checked == name and name in host._VERIFY_PRODUCTS and not host._install_gate(name, work):
                if host.read_bytes(path) == work:
                    return True, ""
                return False, "临时文件回读与要部署的字节不一致，没有覆盖"
            if work is not None and checked == name and default_checker and bytes_digest(work) in _SYNTAX_CHECKED \
                    and host.read_bytes(path) == work:
                return True, ""   # 同一份字节组合时刚用 node --check 验过：这里只确认临时文件就是它，不再起第二个 node
            return self._check_file(path, checked)
        return check

    @staticmethod
    def _changes(active, comp):
        """这次切换要动盘的文件：(内容或删除状态变了的, 随贡献退栈的任务新增文件)。
        活动组合里有、候选组合里没有的任务新增文件：它的贡献退栈了（停用、撤销、工作树删掉了它）。基线文件恒在
        组合里，所以只会是任务带进来的（不看它们的话，文件会留在盘上成了协议看不见的孤儿）"""
        changed = [n for n in sorted(comp["files"]) if (active.get(n, {}).get("sha") != comp["files"][n].get("sha"))
                   or (comp["files"][n].get("deleted") != active.get(n, {}).get("deleted"))]
        retired = [n for n in sorted(active) if n not in comp["files"] and not active[n].get("deleted")]
        return changed, retired

    def _activate(self, store, cur, tx, comp, renderer_before=False, python_before=None, supervisor_before=None):
        """锁内写入与发布：逐文件原子替换（备份、写前比对、写后回读沿用 install_file），业务域整组发就绪清单。
        任一文件没写成功就不发布它所在的组，由调用方补偿。renderer_before／python_before／supervisor_before 都是调用方
        在取锁之前做好的快照：渲染端「动盘之前」的页面集合、常驻 Python 进程集合、动盘时在跑的宿主进程——锁内不起子进程。"""
        host = self.host
        target = self.runtime
        active = cur["composition"]["files"]
        stamp = time.strftime("%Y%m%d-%H%M%S")
        changed, retired = self._changes(active, comp)
        needs_probe = any(n in host.RENDERER_FILES for n in changed + retired)
        if renderer_before is False:
            renderer_before = None   # 调用方没有预先探过：没有「动盘之前」的快照，不在锁内补探
        tx["rendererBefore"] = renderer_before if needs_probe else None
        if any(n.endswith(".py") for n in changed + retired):   # 入口或闭包里的依赖变了：常驻进程都会换新
            tx["pythonBefore"] = sorted(python_before) if python_before is not None else None
        tx["activatedAt"] = time.time()   # 动盘之前：常驻泵之后落的失败记录才算这次部署造成的（_python_failed）
        tx["supervisorBefore"] = supervisor_before   # 动盘时在跑的是哪个宿主进程（T08：换 session 的对账基准）
        for name in changed + retired:
            new = comp["files"].get(name)
            old = active.get(name)
            if new is None or new.get("deleted"):
                if old and not old.get("deleted") and name not in cur["baseline"]["files"]:
                    disk = host.read_bytes(target / name)
                    if disk is not None:
                        pre = store.put(disk)
                        # 与替换分支同一条纪律：先持久化意图（前镜像）再动盘，成功后才记 ok——先删后记的话，
                        # 删完到记日志之间崩溃，接管者不知道这个文件该不该在，补偿也不会把它放回来
                        write = {"name": name, "pre": pre, "post": None, "state": "pending", "detail": "任务新增的文件随贡献退栈：移除"}
                        tx["writes"].append(write)
                        store.write_tx(tx)
                        fault("write", "before", self.runtime)
                        try:
                            _unlink_retrying(target / name)
                            state, detail = "ok", "已移除（由任务新增的文件）"
                        except OSError as exc:
                            state, detail = "error", str(exc)
                        write.update(state=state, detail=str(detail)[:200])
                        store.write_tx(tx)
                        fault("write", "after", self.runtime)
                elif old and not old.get("deleted"):
                    tx["deferredRemoval"].append(name)   # 基线文件不由本协议删除：留给可信同步
                    left = disk_digest(target / name)     # 留在盘上的是删除前那一版（可能是本任务自己改过的字节）：
                    if left is not None:                  # 记下来，之后的读集与漂移判定才不会把它当外部写入
                        tx.setdefault("deferredKept", {})[name] = left
                continue
            disk = host.read_bytes(target / name)
            if disk is not None and bytes_digest(disk) == new["sha"]:
                continue   # 已就位（崩溃恢复／等效重组）
            step = {"name": name, "work": store.get(new["sha"]), "run": disk}
            if name in host._VERIFY_PRODUCTS and host._install_gate(name, step["work"]):
                # deploy_hot 的写盘闸只放行本进程验过的字节。组合阶段（锁外）已经验过的这里直接放行——不再按分片表
                # 物化一遍、派生一遍原文（真实规模一次约 30ms，而且是在锁内）。到这里还没有验证记录的只有验不了的
                # 那一种（整体封存的遗留字节）：补验一次，验不了就让写盘闸照旧拦下
                _verify_product_bytes(host, store, name, step["work"], comp["files"][name].get("shards"), self.tool_dir)
            pre = store.put(disk) if disk is not None else None
            # 先持久化意图（前镜像＋后镜像）再动磁盘：写盘中途崩溃的接管者据此知道该还原成什么
            write = {"name": name, "pre": pre, "post": new["sha"], "state": "pending", "detail": ""}
            tx["writes"].append(write)
            store.write_tx(tx)
            fault("write", "before", self.runtime)
            try:
                state, detail = host.install_file(step, target, meta_reason(tx), stamp, self._write_check(step))
            except OSError as exc:
                state, detail = "error", str(exc)
            write.update(state=state, detail=str(detail)[:200])
            if state != "ok":
                write["post"] = None if state in ("syntax", "race", "readonly", "locked", "unverified") else write["post"]
            store.write_tx(tx)
            fault("write", "after", self.runtime)
        fault("writes", "after", self.runtime)   # 本事务的全部文件都已替换、落日志；就绪清单还没发
        registry = self._registry()
        owner = host.domain_owner(registry)
        landed_ok = all(w["state"] == "ok" for w in tx["writes"])
        touched_groups = sorted({owner[n] for n in changed if owner.get(n)})
        for group in touched_groups:
            members = list(registry[group])
            bad = [w["name"] for w in tx["writes"] if w["state"] != "ok" and owner.get(w["name"]) == group]
            on_disk = all(comp["files"].get(n, {}).get("deleted") or
                          bytes_digest(host.read_bytes(target / n)) == comp["files"][n]["sha"] for n in members if n in comp["files"])
            row = {"group": group, "files": members, "transactionId": None, "result": None, "reason": None}
            tx["ready"].append(row)
            if bad or not on_disk:
                row.update(result="NOT_PUBLISHED", reason="同组文件没有全部写成功")
                continue
            if not landed_ok:
                row.update(result="NOT_PUBLISHED", reason="事务里有文件没写成功，整组不发布")
                continue
            live = self._live()
            if live is None:
                row.update(result="PENDING_START", reason="没有运行中的主进程监督核")
                continue
            running = sorted(item.get("name") for item in ((live.get("groups") or {}).get(group) or {}).get("files") or [])
            if running != sorted(members):
                row.update(result="RESTART_REQUIRED", reason="运行中的引导层登记的组文件集与磁盘上的不同")
                continue
            row.update(transactionId=tx["txId"], epoch=tx["epochs"][group], result="PUBLISHING")   # 先记意图
            store.write_tx(tx)
            fault("publish", "before", self.runtime)
            host._publish_domain_ready(target, group, members, transaction_id=tx["txId"], epoch=tx["epochs"][group], source="dev",
                                       extra=self._manifest_extra(tx, comp["vectorDigest"]))
            row.update(result="PUBLISHED")
            store.write_tx(tx)
            fault("publish", "after", self.runtime)
        self._phase(tx, "ACTIVATED")
        store.write_tx(tx)
        fault("activate", "after", self.runtime)
        return landed_ok

    def _probe_renderer(self):
        if self.evidence is None:
            return None
        ok, rows = self.evidence(self.node, self.port)
        return rows if ok else None

    # ---------- 取证
    def _collect_evidence(self, tx, wait=None):
        """锁外等健康检查：业务域按本次事务号对监督核回执；渲染端／常驻 Python／热主模块各给独立结论。
        别人的更新满足不了这里的强判据（事务号／字节摘要），旧引导给不了强证据时如实标「待验证」。"""
        host = self.host
        wait = self.wait if wait is None else wait
        live = self._live()
        # 宿主在动盘之后换了 session（重启）：前后不是同一个宿主进程——各路证据里凡是按「同一进程」比的都要打折看
        before_instance = tx.get("supervisorBefore")
        now_instance = (live or {}).get("runtimeInstanceId")
        session_changed = bool(before_instance and now_instance and before_instance != now_instance)
        changed = [w["name"] for w in tx["writes"] if w["state"] == "ok"]
        ev = {"domains": {}, "renderer": None, "python": None, "mainModules": None, "supervisor": bool(live),
              "tx": tx["txId"], "states": []}
        states = ev["states"]
        for row in tx["ready"]:
            if row.get("transactionId") is None:
                ev["domains"][row["group"]] = {"group": row["group"], "result": row["result"], "reason": row.get("reason")}
                states.append("OFFLINE" if row["result"] == "PENDING_START" else
                              "RESTART_REQUIRED" if row["result"] == "RESTART_REQUIRED" else "FAILED")
                continue
            outcome, after, elapsed = self._wait_domain_receipt(row, tx, wait)
            manifest = {"transactionId": row["transactionId"],
                        "files": [{"name": n, "sha256": tx["composition"]["files"][n]["sha"]} for n in row["files"]]}
            report = host.domain_report(row["group"], row["files"], manifest, live, after, outcome, elapsed, self.runtime)
            report["tx"] = tx["txId"]
            if row.get("receipt"):
                report["receipt"] = row["receipt"]
                within, basis = _activation_latency(tx, row["receipt"].get("at"))   # 回执是监督核换代时自己写的
                if within is not None:
                    report["withinMs"], report["withinMsBasis"] = within, basis
            if row.get("staleReceipt"):
                report["staleReceipt"] = row["staleReceipt"]   # 上一个宿主进程的回执：单列，不当现在的证据
            for key in ("transientReceipt", "unverifiedReceipt", "digestMismatch"):
                if row.get(key):
                    report[key] = row[key]   # 回执为什么没算数：非终态／没有可比的宿主实例号／在用摘要对不上
            if not report.get("reason") and row.get("receipt"):
                report["reason"] = "监督核回执：%s" % row["receipt"].get("state")   # 回执里的结论带进报告，别只留一句「待验证」
            if session_changed:
                report["boot_identity_equal"] = False          # 动盘时在跑的宿主进程已不是现在这个：按当前 session 判
            ev["domains"][row["group"]] = report
            if outcome in host.DOMAIN_PASSED:
                states.append("VERIFIED")
            elif outcome in DOMAIN_FAILED:
                states.append("FAILED")
            elif outcome in DOMAIN_RESTART:
                states.append("RESTART_REQUIRED")
                report["result"] = "RESTART_REQUIRED"
                report["reason"] = "热更新已关闭或引导层待重启：文件已落盘，重启后装配"
            else:
                states.append("UNVERIFIED")
        if any(n in host.RENDERER_FILES for n in changed):
            ev["renderer"] = {"state": "UNVERIFIED", "files": changed, "detail": "接管提交在部署锁内进行，不连调试端口（锁内禁止等 CDP）：渲染端是否换新由事后的 --verify 核对"} \
                if self._no_probe else self._renderer_evidence(tx, changed, wait)
            states.append(ev["renderer"]["state"])
        # 随贡献退栈被移除的文件不在候选组合里：新起的常驻实例不会（也不该）加载它，不拿它去对 ready 记录
        python_files = [n for n in changed if n.endswith(".py") and n in tx["composition"]["files"]]
        if python_files:
            # 常驻 Python：入口或闭包依赖（usage_stats.py、token_pricing.py…）任一变了都走这条——强证据是 ready 记录里
            # 闭包各文件的加载摘要等于组合。只改依赖、入口没动的也算在内：它们同样要等常驻进程换新
            ev["python"] = self._python_evidence(tx, python_files, wait)
            states.append(ev["python"]["state"])
        others = [n for n in changed if n not in host.RENDERER_FILES and not n.endswith(".py") and n not in host.DOMAIN_FILES
                   and n in tx["composition"]["files"]]
        if others:
            ev["mainModules"] = self._main_modules_evidence(others, tx, wait)
            states.append(ev["mainModules"]["state"])
        ev["states"] = sorted(set(states))
        ev["hostSession"] = {"before": before_instance, "now": now_instance, "changed": session_changed}
        return ev

    def _renderer_evidence(self, tx, changed, wait):
        host = self.host
        before = tx.get("rendererBefore")
        expected = tx["composition"]["files"].get("overlay.js", {}).get("sha")
        if self.evidence is None or before is None:
            return {"state": "OFFLINE", "detail": "渲染端取证不可达（调试端口没开或页面里没有浮层）", "files": changed}
        deadline = time.time() + max(0, wait)
        weak = None
        before_pages = {_page_label(r.get("url")) for r in before if isinstance(r, dict) and r.get("url")}
        while True:
            ok, rows = self.evidence(self.node, self.port)
            if ok:
                strong = [r for r in rows if isinstance(r, dict) and expected and r.get("digest") == expected]
                pages = [{"url": _page_label(r.get("url")), "digest": (r.get("digest") or "")[:12], "gen": r.get("gen")}
                         for r in rows if isinstance(r, dict)]
                seen = {_page_label(r.get("url")) for r in rows if isinstance(r, dict) and r.get("url")}
                accounting = {"verified": [p["url"] for p in pages if p["digest"] == (expected or "")[:12]],
                              "pending": [p["url"] for p in pages if p["digest"] != (expected or "")[:12]],
                              "gone": sorted(before_pages - seen)}   # 已关闭或已导航走的窗口单列，旧证据不通用
                if strong:
                    # 新代把自己建成的时刻记在页面里（window.__zusageBootedAt）：有它就是直测值，没有就只是取证上界
                    within, basis = _activation_latency(tx, next((r.get("bootedAt") for r in strong if _is_int(r.get("bootedAt"))), None))
                    return {"state": "VERIFIED", "detail": "页面里实际加载的 overlay.js 摘要等于组合", "files": changed,
                            "pages": pages, "windows": accounting, "withinMs": within, "withinMsBasis": basis}
                if accounting["pending"] and weak is None:
                    weak = {"state": "WEAK", "detail": "部分窗口还没换到新摘要（后台节流），已换的按窗口列出", "files": changed,
                            "windows": accounting}
                if host.generation_advanced(before, rows):
                    weak = {"state": "WEAK", "detail": "__zusageGen 递增，但引导层不暴露加载摘要（旧 loader）：待验证", "files": changed}
            if wait == 0 or time.time() >= deadline:
                return weak or {"state": "UNVERIFIED", "detail": "没有取到页面加载摘要，也没有代际递增", "files": changed,
                                "windows": accounting if ok else None}
            time.sleep(0.25 if ok else host.POLL_S)

    def _python_evidence(self, tx, changed, wait):
        host = self.host
        if self.pids is None:
            return {"state": "OFFLINE", "detail": "本平台无法查看进程", "files": changed}
        same = lambda pids: None if pids is None else sorted(set(pids))   # 部署前记的是排序后的列表，此刻取的是集合：按同一形状比
        before = same(tx.get("pythonBefore"))
        current = same(self.pids())
        if current is None or before is None:
            return {"state": "OFFLINE", "detail": "本平台无法查看进程或部署前没有取到常驻进程集合", "files": changed}
        ready = self._python_ready(tx, changed)
        if ready:
            return ready
        failed = self._python_failed(tx)
        if failed:
            return failed
        # 等待窗只是上限：部署前没有常驻进程在跑（闲置自退了、或从没起过），没有「更替」可等，只短暂等一下新进程自己报
        # 加载摘要；有常驻进程，最多等一个轮询间隔加启动。等满整个窗口的话，常驻服务没被换掉的环境里每一次改 Python 的
        # 部署都要多等一个窗口，而等来的仍然只是「待验证」
        deadline = time.time() + min(max(0, wait), PY_COLD_WAIT_S if not before else PY_WAIT_CAP_S)
        while wait and time.time() < deadline:
            time.sleep(min(host.POLL_S, max(0.0, deadline - time.time())))   # 轮询间隔不越过剩余的等待窗
            ready = self._python_ready(tx, changed)
            if ready:
                return ready
            failed = self._python_failed(tx)
            if failed:
                return failed
            current = same(self.pids())
            if current is not None and current != before:
                return {"state": "WEAK", "detail": "常驻进程更替，但服务不暴露加载摘要（旧内核）：待验证", "files": changed}
        if current != before:
            return {"state": "WEAK", "detail": "常驻进程更替，但服务不暴露加载摘要（旧内核）：待验证", "files": changed}
        return {"state": "UNVERIFIED", "detail": "没有看到常驻进程更替", "files": changed}

    def _python_failed(self, tx):
        """常驻泵的状态记录（.main-gen/py-state.json，domain-stats-pump 在转折点写）：本事务写入之后，新字节的在用
        实例连着早退、已回退一次性查询（mode=oneshot）或根本起不来——这是明确失败，不是「没取到证据」：调用方按
        前镜像联动恢复（渲染端等同一事务的组一起回到上一代），不等满整个等待窗。旧记录、没有记录返回 None。"""
        try:
            row = json.loads((self.runtime / ".main-gen" / "py-state.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if not isinstance(row, dict) or row.get("schema") != 1 or not _is_int(row.get("at")):
            return None
        since = tx.get("activatedAt")
        if not since or row["at"] < int(since * 1000) - 1500:   # 时钟精度与跨进程抖动留 1.5s；更早的记录不是这次部署造成的
            return None
        if row.get("mode") == "oneshot" or row.get("reason") in ("fallback", "spawn-failed"):
            return {"state": "FAILED", "files": [self.host.PYTHON_DAEMON], "record": row,
                    "detail": "新字节的常驻服务连着早退，已回退一次性查询（%s）：%s" % (
                        row.get("reason"), str(row.get("error") or "进程反复退出")[:120])}
        return None

    def _main_modules_evidence(self, others, tx, wait):
        """热主模块：引导层把实际加载的摘要（loadedHashes）随监督核证据落盘——逐个对组合摘要。
        只认「这次动盘之后才成立、且写出它的宿主进程还在」的证据。热主模块换新后引导层未必立刻重写证据文件，盘上
        留着的常常是动盘之前的旧摘要：两个任务对同一个模块 A→B→A 来回切（回滚、撤销正是这个形态）时，旧证据恰好
        等于这次要部署的字节，照旧会被判成「已加载」——那是假的。拿不出新证据就如实待验证，不拿旧证据顶替。
        宿主没在跑直接算离线，不等满取证窗。"""
        want = {n: tx["composition"]["files"][n]["sha"] for n in others}
        since_ms = (tx.get("activatedAt") or 0) * 1000
        deadline = time.time() + max(0, wait)
        while True:
            live = self._live()
            if live is None:
                return {"state": "OFFLINE", "files": others, "detail": "没有运行中的主进程监督核：热主模块待宿主启动时装配"}
            loaded = live.get("loaded") or {}
            hot, hot_at, written = loaded.get("hot"), loaded.get("hotAt") or {}, live.get("writtenAt")

            def fresh(name):   # 这一份加载摘要是不是这次动盘之后才成立的
                stamp = hot_at.get(name)
                if stamp is None:
                    stamp = written   # 引导层没有按模块记加载时刻（旧证据）：退回证据文件自己的写出时刻
                return isinstance(stamp, (int, float)) and not isinstance(stamp, bool) and stamp >= since_ms - 1
            if isinstance(hot, dict):
                if all(fresh(n) for n in others) and all(hot.get(n) == sha for n, sha in want.items()):
                    return {"state": "VERIFIED", "files": others, "detail": "主进程实际加载的模块摘要等于组合（动盘之后才成立的证据）",
                            "withinMs": _since_activation(tx), "withinMsBasis": "observed"}   # 热主模块自己不记生效时刻：只有取证上界
                if time.time() >= deadline:
                    detail = ("盘上的监督核证据早于这次动盘（热主模块换新后引导层没有重写证据）：拿不出「此刻加载的就是组合里的那份」的证明，"
                              "不拿旧证据顶替" if not all(fresh(n) for n in others) else
                              "主进程加载的模块摘要还没换成组合里的（loader 按 mtime 轮询，后台窗口会推迟）")
                    return {"state": "UNVERIFIED", "files": others, "detail": detail,
                            "expected": want, "loaded": {n: hot.get(n) for n in others}}
            elif time.time() >= deadline:
                return {"state": "UNVERIFIED", "files": others, "detail": "运行中的引导层不暴露加载摘要（旧 loader）：按模块行为验证"}
            time.sleep(0.1)

    def _python_ready(self, tx, changed=None):
        """常驻服务的内部 ready 记录（zusage.py serve 起进程即写：实例 nonce、协议版本、闭包各文件的加载摘要）。
        记录里的进程此刻还在、入口摘要等于组合，才算强证据；没有记录或对不上返回 None 走弱判据。changed 是这次改了的
        Python 文件：其中任何一个不在记录里，说明出记录的实例没加载它（是换了闭包之前的实例），不算这个组合的证据。"""
        comp = tx["composition"]["files"]
        daemon = self.host.PYTHON_DAEMON
        expected = comp.get(daemon, {}).get("sha")
        if not expected:
            return None
        folder = self.runtime / ".main-gen" / "py-ready"
        try:
            names = sorted(os.listdir(folder))
        except OSError:
            return None
        live = self.pids() if self.pids is not None else None
        for name in names:
            path = folder / name
            if path.is_symlink() or not name.endswith(".json"):
                continue
            try:
                row = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if not isinstance(row, dict) or row.get("schema") != 1 or row.get("entry") != daemon or not _is_int(row.get("pid"), 1):
                continue
            if live is not None and row["pid"] not in live:
                # 记录的进程已不在：旧实例留下的（服务被 SIGTERM 时来不及自清）。顺手清掉——记录只增不减会无界堆积；
                # 只删名字形状对、内容读得出的，别的形态一律不碰
                if _READY_RE.fullmatch(name):
                    try:
                        os.unlink(str(path))
                    except OSError:
                        pass
                continue
            files = row.get("files") if isinstance(row.get("files"), dict) else {}
            if not isinstance(files.get(daemon), str) or any(n not in comp for n in files):
                continue   # 入口不在记录里、或记录里有组合之外的文件：不是这个组合的实例
            wanted = {n: comp[n]["sha"] for n in files}
            if files[daemon] != expected or any(files[n] != wanted[n] for n in wanted):
                continue   # 入口或闭包里别的文件还是旧字节：换新没换全
            if changed and any(n not in files for n in changed):
                continue   # 这次改了的 Python 文件不在记录里：出记录的实例没加载它
            within, basis = _activation_latency(tx, _recorded_seconds(row.get("at")))   # ready 记录是常驻进程自己写的
            return {"state": "VERIFIED", "detail": "常驻服务报出的加载摘要等于组合", "files": sorted(wanted),
                    "pid": row["pid"], "nonce": row.get("nonce"), "proto": row.get("proto"), "python": row.get("python"),
                    "pyc": row.get("pyc"), "withinMs": within, "withinMsBasis": basis}
        return None

    # ---------- 请求幂等（部署／撤销／停用／恢复／紧急回退共用）----------
    def _request(self, manifest, operation, subject_task_id, request_id, arguments, ident=None):
        """把 requestId 组成请求：身份（requestKey）与参数指纹分开算；非业务参数由调用方挡在 arguments 之外。
        没有 requestId 返回 None。调用方是跑着本工具的工作树：有任务 UUID 用它，没有（从未发布过）退回 gitdir 身份。"""
        if not request_id:
            return None
        if not _valid_request_id(request_id):
            raise Hot3Error("ABORTED", "--request-id 只能含字母、数字、. _ -，最长 64 个字符，不能是 Windows 设备名（NUL、CON 之类）")
        caller = ident or task_identity(self.tool_dir) or {}
        caller_id = caller.get("taskId") or ("gitdir:" + caller["gitdirId"] if caller.get("gitdirId") else None)
        record = {"schema": REQUEST_SCHEMA, "requestId": request_id, "operation": operation,
                  "targetId": manifest["targetId"], "repoId": caller.get("repoId"), "callerTaskId": caller_id,
                  "subjectTaskId": subject_task_id, "arguments": arguments,
                  "fingerprint": request_fingerprint(arguments)}
        record["requestKey"] = request_key(target_id=record["targetId"], repo_id=record["repoId"],
                                           caller_task_id=caller_id, subject_task_id=subject_task_id,
                                           operation=operation, request_id=request_id)
        return record

    def _legacy_request(self, store, req):
        """旧版请求记录（requests/<requestId>.json：只有部署写、不带身份与参数）：证明得了归属才认——结果里的任务、
        事务日志里的任务都得是本次的调用任务兼目标任务。证明不了的留在原地不信任（不跨任务读旧缓存，这个请求按新
        身份另算）；证明得了的按新身份落一份，指纹记为空：旧记录没有参数可比，按它当年的语义只认 requestId。"""
        if req["operation"] != "deploy" or not _valid_request_id(req["requestId"]):
            return None
        try:
            old = store.read_json(store.request_path(req["requestId"]))
        except Hot3Error:
            return None
        if not isinstance(old, dict) or old.get("schema") == REQUEST_SCHEMA or not isinstance(old.get("result"), dict):
            return None
        task_id = req["callerTaskId"]
        tx = store.read_tx(old["txId"]) if _TX_RE.fullmatch(str(old.get("txId") or "")) else None
        if not task_id or task_id != req["subjectTaskId"] or (old["result"].get("task") or {}).get("taskId") != task_id \
                or tx is None or tx.get("outcome") != "COMMITTED" or (tx.get("subject") or {}).get("taskId") != task_id:
            return None
        record = dict(req, owner=tx.get("owner") or {}, txId=tx["txId"], state="COMMITTED", fingerprint=None,
                      migrated=True, at=old.get("at"), committedAt=(tx.get("phases") or [{}])[-1].get("at"), result=old["result"])
        if not store.volatile:
            store.write_request(record)
        return record

    def _rebuild_result(self, tx):
        """结果缓存没写成（提交之后、写缓存之前进程没了）：按事务日志把原始结果重建出来——事务日志与权威清单
        才是真实提交结果的出处，结果缓存只是缓存。"""
        subject = tx_subject(tx)
        res = _outcome_result(tx, tx["composition"], dict(tx.get("base") or {}, baseline=None), tx.get("subject"),
                              ((tx.get("vectorChange") or {}).get(subject) or {}).get("rev") if subject else None, {})
        if isinstance(tx.get("resultExtra"), dict):
            res["recovery"] = tx["resultExtra"]
        return res

    def _request_view(self, prior, task, still, cur, rebuilt=False):
        """结果里的请求小节：原始请求身份、原始事务、「曾经成功」之外「此刻是否仍在生效」与当前实际活动代次。"""
        subject = prior.get("subjectTaskId")
        return {"requestId": prior["requestId"], "requestKey": prior["requestKey"], "operation": prior["operation"],
                "task": {"taskId": subject, "short": subject[:8] if subject else None, "label": task.get("label")},
                "txId": prior.get("txId"), "committedAt": prior.get("committedAt"), "stillActive": still,
                "superseded": bool(cur.get("head")) and cur.get("head") != prior.get("txId"),
                "activeGeneration": cur["generation"], "rebuilt": rebuilt}

    def _replay_result(self, cur, tx, prior):
        """原始结果（声明里的缓存；缓存没写成就按事务日志重建）加上「此刻是否仍在生效」——曾经成功与此刻仍有效分开说：
        部署／撤销／恢复看目标任务的当前修订，停用看它的状态，紧急回退看其后有没有别的事务。"""
        cached = prior.get("result")
        # 恢复时按日志补写的缓存（recovered）也是重建的结果：比执行者自己写的少一些对账字段，照实标成重建的
        rebuilt = not isinstance(cached, dict) or bool(prior.get("recovered"))
        res = dict(cached if isinstance(cached, dict) else self._rebuild_result(tx))
        task = (cur.get("tasks") or {}).get(prior.get("subjectTaskId")) or {}
        if prior.get("operation") == "suspend":
            still = task.get("state") == "suspended"
        elif prior.get("subjectTaskId") is None:
            still = cur.get("head") == prior.get("txId")
        else:
            still = task.get("state") == "active" and task.get("rev") == res.get("revision")
        res["replayed"] = True
        res["timings"] = {}   # 重放不冻结、不组合：缓存的耗时是原事务的，原样报出来会让人以为重放也花了那么久
        res["request"] = self._request_view(prior, task, still, cur, rebuilt=rebuilt)
        return res

    def _resolve_request(self, store, cur, req):
        """这个请求以前提交过没有——只认持久的请求声明、事务日志与权威清单（结果缓存只是缓存）。
        返回 (kind, payload)：none 没见过；replay 已提交（原始结果, 声明）；retry 上一次尝试没有留下任何成果
        （已按前镜像回滚，或声明了却没写成事务而所有者已不在），可以干净地再来一次；inprogress 它的事务由一个还活着
        的所有者在执行，等它；deferred 它的事务还在未决表里但不是在等一个活着的所有者（终态已落清单没跟上、所有者
        已不在）——交给未决闸按日志接管推进，之后才谈重放；conflict 同一身份不同参数；unknown 记录都没了、
        无从确认原操作是否发生过。"""
        prior = store.read_request(req["requestKey"]) or self._legacy_request(store, req)
        if prior is None:
            return "none", None
        if prior.get("fingerprint") is not None and prior["fingerprint"] != req["fingerprint"]:
            return "conflict", prior
        tx_id = prior.get("txId")
        tx = store.read_tx(tx_id) if _TX_RE.fullmatch(str(tx_id or "")) else None
        if tx is not None and tx.get("requestKey") not in (None, req["requestKey"]):
            return "none", None   # 事务日志记的是别的请求：这份声明对不上号，不拿它当「执行过」的凭据
        if tx is not None:
            outcome = tx.get("outcome")
            if tx_id in cur["pending"]:
                owner = tx.get("owner")
                if not same_session(owner, session_id()) and owner_alive(owner, self.alive):
                    return "inprogress", tx      # 所有者还在：不接管活着的所有者，等它
                return "deferred", tx            # 未决闸按日志接管推进（提交补齐／补偿），之后才谈重放
            if outcome == "COMMITTED":
                if not _cached_result_ok(prior):
                    prior = dict(prior, result=None)   # 结果缓存不成形：按事务日志重建，不拿坏缓充实话
                return "replay", (self._replay_result(cur, tx, prior), prior)
            if outcome == "RECOVERY_REQUIRED":
                return "inprogress", tx          # 日志与磁盘现状对不上、等人核对：不重复执行
            return "retry", prior                # 已按前镜像回滚，或预留没走完（日志在、未决表里没有它）：没有任何成果
        if prior.get("state") == "COMMITTED" or prior.get("result"):
            if not _cached_result_ok(prior):
                return "unknown", prior          # 事务日志已过保留期而结果缓存不成形：无从确认，不重复执行
            return "replay", (self._replay_result(cur, None, prior), prior)
        if prior.get("logged"):
            return "unknown", prior              # 事务日志写过、如今不在（人工删除、盘坏）：无从确认，不重复执行
        owner = prior.get("owner") or {}
        if not same_session(owner, session_id()) and owner_alive(owner, self.alive):
            return "inprogress", prior          # 声明了、事务日志还没落：所有者还在，等它
        return "retry", prior

    @staticmethod
    def _request_conflict(req, prior):
        return Hot3Error("REQUEST_ID_CONFLICT",
                         "--request-id %s 已经用不同的参数提交过（%s），这次没有执行：重放只认参数完全相同的请求"
                         % (req["requestId"], prior.get("operation")),
                         {"requestId": req["requestId"], "operation": req["operation"], "tx": prior.get("txId"),
                          "submitted": req["arguments"], "earlier": prior.get("arguments")})

    @staticmethod
    def _request_unknown(req, prior):
        return Hot3Error("REQUEST_UNKNOWN", "--request-id %s 的原事务（%s）的事务日志已不在、结果记录也没有了：无法确认原操作"
                         "是否发生过，这次没有执行" % (req["requestId"], prior.get("txId")),
                         {"requestId": req["requestId"], "tx": prior.get("txId")})

    @staticmethod
    def _in_progress(req, payload):
        tx_id, owner = (payload or {}).get("txId"), (payload or {}).get("owner") or {}
        if (payload or {}).get("outcome") == "RECOVERY_REQUIRED":
            return Hot3Error("RECOVERY_REQUIRED", "同一个 --request-id 的事务 %s 日志与磁盘现状对不上，没有自动改写、没有再次执行："
                             "按 --status 核对后 --recover" % tx_id, {"tx": tx_id, "requestId": req["requestId"]})
        where = ("事务 %s 正在执行" % tx_id) if tx_id else "请求已经声明、事务还没落日志"
        return Hot3Error("IN_PROGRESS", "同一个 --request-id（%s）的%s（所有者进程 %s 还在），这次没有再次执行；它结束后再提交就是重放"
                         % (req["requestId"], where, owner.get("pid")),
                         {"requestId": req["requestId"], "tx": tx_id, "owner": owner.get("pid")})

    def _resolve_errors(self, req, kind, payload):
        """两种重放路径共用的结局：冲突／无从确认直接抛；在途返回 True 交给调用方按等待窗处理。"""
        if kind == "conflict":
            raise self._request_conflict(req, payload)
        if kind == "unknown":
            raise self._request_unknown(req, payload)
        return kind == "inprogress"

    def _request_fast(self, store, manifest, req):
        """锁外的快速重放：认得出的已提交结果直接返回（省掉冻结与组合，不重新读工作树）；所有者还在的在途请求按
        等待窗在锁外等它到终态。其余（没见过、上一次已回滚、事务还在未决表里等接管）照常往下走，锁内再判一次。
        返回 (是否直接返回, 结果)。"""
        if req is None:
            return False, None
        kind, payload = self._resolve_request(store, manifest, req)
        if kind == "replay":
            if not isinstance(payload[1].get("result"), dict):
                self._cache_missing(store, payload[1])   # 记录里没有可用的结果：按日志重建并补写，之后不必再靠日志
            return True, payload[0]
        if not self._resolve_errors(req, kind, payload):
            return False, None
        if self.wait <= 0:
            raise self._in_progress(req, payload)
        fresh = self._await_foreign(store, store.load(), time.time() + self.wait)
        if fresh is not None:
            kind, payload = self._resolve_request(store, fresh, req)
            if kind == "replay":
                if not isinstance(payload[1].get("result"), dict):
                    self._cache_missing(store, payload[1])
                return True, payload[0]
            if not self._resolve_errors(req, kind, payload):
                return False, None       # 等完了它也还没提交成功：照常走，锁内再判一次
        raise self._in_progress(req, payload)

    def _request_locked(self, store, cur, req):
        """锁内、未决闸之后的权威判定（调用方持有部署锁）。返回原始结果（调用方直接返回它）或 None（照常执行）。"""
        kind, payload = self._resolve_request(store, cur, req)
        if kind == "replay":
            res, prior = payload
            if not isinstance(prior.get("result"), dict):
                self._cache_missing(store, prior)
            return res
        if kind == "deferred":
            # 未决闸走完它还在未决表里：日志与磁盘现状对不上，不重复执行
            raise self._in_progress(req, dict(payload, outcome="RECOVERY_REQUIRED"))
        if self._resolve_errors(req, kind, payload):
            raise _Wait(0.2, self._in_progress(req, payload))   # 声明了却还没落事务日志、所有者还在：放掉锁等它
        return None

    def _cache_request(self, store, prior, res):
        """把已提交请求的结果写进请求记录（缓存）。写不成不影响协议（事务已经提交，不能因为缓存没写成改口）：
        重放时按事务日志重建。"""
        try:
            fault("requestResult", "before", self.runtime)
            store.write_request(dict(prior, state="COMMITTED", result=res, committedAt=time.time()))
            fault("requestResult", "after", self.runtime)
        except OSError as exc:
            self.log("请求 %s 的结果缓存没有写成（%s）：重放时按事务日志重建" % (prior.get("requestId"), exc))

    # ---------- 操作意图（依赖旧状态的操作的锁内复核）----------
    @staticmethod
    def _task_stamp(cur, task_id):
        """任务此刻的状态三元组：修订、活动状态、变更序号。"""
        row = (cur.get("tasks") or {}).get(task_id) or {}
        return {"rev": row.get("rev"), "state": row.get("state"), "version": int(row.get("version") or 0)}

    def _verify_intent(self, store, cur, intent):
        """锁内、reserve 之前：操作发起时（锁外）记下的每个受影响任务，此刻必须还是当时的修订、状态与变更序号。
        事务里重读了清单、重新组合之后，原操作的前置条件要重新成立才算数——不相关任务的变化不影响（它们按新基线
        重算后照常保留）。变更序号单调：换了又换回来（ABA）同样算变过。联合撤销／停用再算一遍依赖方：等待期间
        新出现的依赖方不在原授权集合里，不擅自扩大联合事务。"""
        if intent is None:
            return
        subject = intent.get("subject")
        if intent["operation"] == "deploy" and subject:
            # 两份副本同时首次部署，锁外的身份预检都可能通过：锁内只认清单里已经登记的那一个
            row = cur["tasks"].get(subject)
            if row is not None:
                _reject_identity_conflict(row, intent.get("identity") or {})
            if row is not None and intent.get("carryFrom") is not None and row.get("rev") != intent["carryFrom"]:
                # 点名范围部署沿用的是「发起时」活动修订里范围外的贡献；等待期间本任务的活动修订变了，旧条目不能带着提交
                raise _Restart("本任务的活动修订在等部署锁期间变了：点名范围外的贡献要按新的活动修订重新沿用")
        for task_id, want in intent["affected"].items():
            if not want.get("checked"):
                continue
            have = self._task_stamp(cur, task_id)
            if have != want["from"] or (want.get("expect") is not None and have["rev"] != want["expect"]):
                raise Hot3Error("STALE", "%s 发起时任务 %s 是修订 %s／状态 %s，现在不是了（修订 %s／状态 %s）：运行目录里是更新的"
                                "成果，这次没有写入；先 --status 看当前状态再决定是否重发"
                                % (intent["operation"], task_id[:8], want["from"]["rev"], want["from"]["state"],
                                   have["rev"], have["state"]),
                            {"operation": intent["operation"], "task": task_id, "expected": want["from"], "actual": have})
        subject = intent.get("subject")
        if intent["operation"] in ("rollback", "suspend") and subject:
            task = cur["tasks"].get(subject) or {}
            if task.get("rev"):
                chain = self._dependents(store, cur, subject, task["rev"])
                extra = [row["task"] for row in chain if row["task"] not in intent["affected"]]
                if extra:
                    raise Hot3Error("BLOCKED_DEPENDENCY", "等待期间出现了原授权集合之外的依赖方（%s），联合事务不擅自扩大；"
                                    "确认后带 --with-dependents 重发" % "、".join(t[:8] for t in extra),
                                    {"chain": chain, "unauthorized": extra})
        if intent["operation"] == "undo":
            stack = cur.get("trusted") or []
            if not stack or stack[-1].get("generation") != intent.get("trustedGeneration"):
                raise Hot3Error("STALE", "上一可信组合在等待期间变了：这次没有写入；重新执行 --undo-last（先 --dry-run 看会回到哪一代）",
                                {"operation": "undo", "expected": intent.get("trustedGeneration"),
                                 "actual": stack[-1].get("generation") if stack else None})

    # ---------- 提交与补偿
    def _apply_commit(self, cur, tx):
        """权威清单按已提交的事务切换（纯内存；调用方负责落盘）：内容变了才进代；向量变了而内容没变是等效。
        可信栈不收「撤销」换下的那一代——那是用户否定的修订，进了栈的话紧跟着的一次紧急回退会把它复活；发布、停用、
        恢复换下的那一代照常进栈（停用之后紧急回退要能把任务带回来），每一条带着它生效时取证有没有全部通过。
        紧急回退对栈的弹出也在这一次切换里：与组合切换同一次落盘，
        提交写到一半崩溃，重入补齐时弹且只弹一次；什么都没变的等效回退不弹、不消耗可信快照。"""
        comp = tx["composition"]
        before = cur["composition"]
        content_changed = comp["contentDigest"] != before["contentDigest"]
        vector_changed = comp["tasks"] != before["tasks"] or comp["order"] != before["order"]
        states = (tx.get("evidence") or {}).get("states") or []
        verified = bool(states) and all(state == "VERIFIED" for state in states)
        if content_changed:
            if tx.get("kind") not in ("rollback", "undo"):
                # 被换下的这一代进可信栈；栈有界。verified 如实记下它生效时取证有没有全部通过——仅落盘、待验证的
                # 那一代不算「已通过运行验证」，紧急回退时照实报
                cur.setdefault("trusted", []).append({"generation": cur["generation"], "tasks": dict(before["tasks"]),
                                                      "verified": bool((cur.get("activation") or {}).get("verified"))})
                cur["trusted"] = cur["trusted"][-8:]
                cur["previousGood"] = cur["trusted"][-1]
            cur["generation"] += 1
        if tx.get("kind") == "undo" and (content_changed or vector_changed):
            cur["trusted"] = (cur.get("trusted") or [])[:-1]   # 已经回到的那一代从可信栈里摘掉：再退是更早的一代
            cur["previousGood"] = cur["trusted"][-1] if cur["trusted"] else None
        cur["composition"] = comp
        cur["compositionVersion"] = int(cur.get("compositionVersion") or 0) + 1   # 每次切换都严增：等效切换与 ABA 也数得出来
        cur["activation"] = {"tx": tx["txId"], "verified": verified, "states": sorted(set(states))}
        for task_id, change in tx["vectorChange"].items():
            task = cur["tasks"].setdefault(task_id, {"createdAt": time.time()})
            was = task.get("rev")
            before_state = task.get("state")
            task.update(state=change["state"], rev=change["rev"], previous=change.get("previous"),
                        candidate=change.get("candidate") or change["rev"], updatedAt=time.time())
            if (task["rev"], task["state"]) != (was, before_state):
                task["version"] = int(task.get("version") or 0) + 1   # 任务变更序号：单调；换了又换回来也不等于没变过
            if tx.get("kind") == "deploy" and tx.get("freezeSeq") is not None:
                task["activeSeq"] = max(int(task.get("activeSeq") or 0), int(tx["freezeSeq"]))   # 最新一次发布意图的冻结序号
            if change["state"] == "active" and change["rev"] and change["rev"] != was:
                # 激活历史（有界）：这个任务实际生效过的修订按先后记下来——回滚据此一步一步往回走。截断时永远留下最老
                # 的一条：它是「这个任务最早生效到哪」的唯一凭据，丢了之后点名回到最老一版再撤销会往前跳
                history = task.setdefault("history", [])
                history.append({"rev": change["rev"], "at": int(time.time() * 1000)})
                task["history"] = truncate_history(history)
                # 这次生效的凭据留在任务条目里：撤销时对账「用户数据在这之后变过没有」不必再扫全部事务日志
                task["activated"] = {"tx": tx["txId"], "at": history[-1]["at"], "userState": tx.get("userState")}
            if change["state"] == "active" and not change["rev"]:
                task["state"] = "active"   # 没有贡献的活动任务：下次发布重新带进来
            if change.get("identity"):   # 首次登记或身份核验后的最新显示信息（路径、分支、克隆与 gitdir 身份）
                task.update(change["identity"])
        cur["head"] = tx["txId"]
        cur["pending"] = [t for t in cur["pending"] if t != tx["txId"]]
        # 留盘表：被任务删除、协议没有删盘的基线文件此刻盘上是哪一版（deferredKept）；文件回到组合里就出表
        kept = dict(cur.get("kept") or {})
        kept.update(tx.get("deferredKept") or {})
        for name, entry in comp["files"].items():
            if not entry.get("deleted"):
                kept.pop(name, None)
        if kept:
            cur["kept"] = kept
        else:
            cur.pop("kept", None)
        cur["updatedAt"] = time.time()

    def _commit_applied(self, cur, tx):
        """事务对权威清单的切换是否已经落盘：head 就是它，或清单已经越过它的基线。"""
        return cur.get("head") == tx["txId"] or \
            (cur["generation"], cur["composition"]["vectorDigest"]) != (tx["base"]["generation"], tx["base"]["vectorDigest"])

    def _finish_committed(self, store, cur, tx):
        """终态已写进事务日志、权威清单却还没跟上（两步之间进程被杀或 save 失败）：按事务日志把这一步补上。
        清单已经在事务之后：只从未决表里摘掉；清单还停在事务的基线：重放同一次切换（幂等——所有要用的都在日志里）；
        停在别处不盲写。回滚终态同理只摘未决表；RECOVERY_REQUIRED 不在这里处理——接管时按盘上现状重新判定。"""
        if tx.get("outcome") == "COMMITTED" and not self._commit_applied(cur, tx):
            self._apply_commit(cur, tx)
            self._mark_activated(store, cur, tx)
            cur.setdefault("recovered", []).append({"tx": tx["txId"], "at": time.time(), "why": "manifest lagged the committed tx"})
            cur["recovered"] = cur["recovered"][-32:]
            store.save(cur)
            self.log("事务 %s 已提交但权威清单没跟上：按事务日志补上了这次切换（第 %d 代）" % (tx["txId"], cur["generation"]))
            return tx
        if tx.get("outcome") in ("COMMITTED", "ROLLED_BACK") and tx["txId"] in cur["pending"]:
            cur["pending"] = [t for t in cur["pending"] if t != tx["txId"]]
            store.save(cur)
        return tx

    def _sweep_superseded(self, store, cur, old_files, revision_refs=None):
        """提交之后立刻收走被这次切换换下、此刻不再被任何记录引用的组合对象（通常是上一代的转换产物，5MB 级）。
        不收的话每发一次 overlay.js 对象库就净涨 5MB：修订里只有分片增量，旧产物对谁都没用了——回滚与紧急回退按修订链
        重新构建产物，接管与补偿只读未决事务自己的前后镜像。调用方持有部署锁。
        保留集＝新权威清单（活动组合、基线、留盘表）＋全部修订＋未决事务引用的对象；只动旧组合里既不在保留集、也不在
        新组合里的那些。任何一份记录读不出就一个都不动（两步回收还会兜底）。
        revision_refs 是调用方在取锁之前算好的「全部修订引用的对象」；没给（接管路径）就在这里算。"""
        try:
            keep = object_refs(cur)
            keep.update((cur.get("kept") or {}).values())
            keep.update(self._revision_refs(store) if revision_refs is None else revision_refs)
            for row in retained_tx_rows(store, cur):
                object_refs(row, keep)
        except Hot3Error:
            return []
        freed = []
        for name, entry in sorted(old_files.items()):
            sha = entry.get("sha")
            if not sha or sha in keep:
                continue
            path = store.object_path(sha)
            try:
                if path.is_symlink() or not path.is_file():
                    continue
                st = os.stat(str(path))
                size = st.st_size
                if st.st_nlink != 1:
                    continue   # 被硬链接的对象不碰，留给回收按它的规矩处理
                if name not in self.host._BUNDLE_SPECS and time.time() - st.st_mtime < SWEEP_GRACE_S:
                    continue   # 整体字节文件可能刚被锁外的冻结按内容复用（Store.put 刷新了修改时刻）、修订还没写出来：这一趟不收。
                #             分片产物不给宽限期：连着几批发布时每批换下的 5MB 都会留下。它被别的发布者的无锁组合复用时
                #             撞上这一趟收走，由锁外组合的「对象缺失 → 重读清单重算」兜住（_transact）
            except OSError:
                continue
            why = _unlink_object(path)
            if why is None:
                freed.append({"name": name, "sha": sha, "bytes": size})
        if freed:
            for row in freed:
                _fsync_dir(store.object_path(row["sha"]).parent)
            self.log("提交后收走 %d 个被换下的组合对象（%d 字节）" % (len(freed), sum(r["bytes"] for r in freed)))
        return freed

    def _mark_activated(self, store, cur, tx):
        """修订生效标记（<修订>.activated，先于权威清单落盘）：回收据此区分「生效过的修订」和「从未生效的修订」。
        清单还没有这本账（旧版清单第一次在新版下提交）时，先把盘上已有的修订全部标记——不追溯旧账，不误删。
        标记写不成不影响提交：清单里的修订、上一个、候选、激活历史同样是保留依据，只是回收会多留几份。"""
        try:
            if not cur.get("revMarkers"):
                for path in retained_rev_paths(store):
                    marker = path.with_name(path.name[:-5] + ACTIVATED_SUFFIX)
                    if not marker.exists():
                        write_bytes_atomic(marker, b"1\n")
                self._backfill_history(store, cur)
                cur["revMarkers"] = True
            for task_id, change in (tx.get("vectorChange") or {}).items():
                if change.get("state") == "active" and change.get("rev"):
                    marker = store.rev_path(task_id, change["rev"]).with_name(change["rev"] + ACTIVATED_SUFFIX)
                    if not marker.exists():
                        write_bytes_atomic(marker, b"1\n")   # 原子写：断电后不留空标记，也不让已提交的修订少了它
        except OSError as exc:
            self.log("修订生效标记没有写全（%s）：回收会多留几份修订" % exc)

    def _backfill_history(self, store, cur):
        """旧版清单没有激活历史：旧版任务在新版下第一次提交时，按还留着的事务日志把每个任务生效过的修订按先后补齐。
        不补的话只能撤销一步——第一次按 previous 指针退回去之后，激活历史里只有这一条，更早生效过的修订只能 --to
        点名才到得了。旧版不裁事务日志，日志在的就原样还原；历史里有而日志证明不了的接在后面（先后无从得知）。"""
        rows = []
        try:
            for path in sorted((store.root / "tx").glob("tx-*.json")):
                try:
                    row = store.read_json(path)
                except Hot3Error:
                    continue
                if isinstance(row, dict) and row.get("outcome") == "COMMITTED":
                    rows.append((((row.get("phases") or [{}])[-1].get("at") or 0), row))
        except OSError:
            return
        rows.sort(key=lambda item: item[0])
        first = {}   # 任务 → {修订: 第一次生效的先后}
        stamps = {}
        for _at, row in rows:
            for task_id, change in (row.get("vectorChange") or {}).items():
                if change.get("state") == "active" and change.get("rev"):
                    stamps.setdefault(task_id, {}).setdefault(change["rev"], int(_at * 1000))
                    first.setdefault(task_id, {}).setdefault(change["rev"], len(first.get(task_id, {})))
        for task_id, order in first.items():
            task = cur["tasks"].get(task_id)
            if not task:
                continue
            known = [item["rev"] for item in task.get("history") or [] if isinstance(item, dict) and item.get("rev")]
            merged = sorted(order, key=order.get) + [rev for rev in known if rev not in order]
            if merged == known:
                continue
            task["history"] = truncate_history([{"rev": rev, "at": stamps[task_id].get(rev, 0)} for rev in merged])

    def _records_are_large(self, store):
        """事务日志超过保留量加余量：提交里顺手裁一次的触发点。带请求号的发布一份请求记录对应一份日志，所以也是
        请求记录压缩的触发点——没人跑 --gc --gc-apply 时 tx/ 与 requests/ 都不该无界增长。"""
        folder = store.root / "tx"
        try:
            return folder.is_dir() and sum(1 for entry in os.scandir(str(folder)) if entry.name.endswith(".json")) > TX_KEEP + TX_PRUNE_SLACK
        except OSError:
            return False

    def _prune_tx_logs_if_large(self, store, cur):
        """事务日志超过保留量一定余量时在提交里顺手裁一次（调用方持有部署锁）。"""
        try:
            if self._records_are_large(store):
                self._prune_tx_logs(store, cur)
        except OSError as exc:
            self.log("事务日志没有裁成（%s）" % exc)

    def _compact_requests_if_large(self, store):
        """同上，压的是请求记录的完整结果（调用方持有部署锁；在这笔事务自己的结果写进记录之后调，上限才是硬的）。"""
        if not self._records_are_large(store):
            return
        try:
            if self._compact_requests(store, time.time())["dropped"]:
                _fsync_dir(store.root / "requests")
        except OSError as exc:
            self.log("请求记录没有压成（%s）" % exc)

    def _revision_refs(self, store):
        """全部修订引用的对象摘要（超集）。修订不可变、只会新增，这一步放在取锁之前做：生效过的修订永久保留，
        在提交里逐份读的话锁的持有时间随历史线性增长。新增的修订引用到的老对象有复用宽限期护着（§10）。读不出返回 None。"""
        refs = set()
        try:
            for path in retained_rev_paths(store):
                row = store.read_json(path)
                if row is not None:
                    object_refs(row, refs)
        except Hot3Error:
            return None
        return refs

    def _commit(self, store, cur, tx, evidence, revision_refs=None):
        """权威清单一次切换。先写事务终态、再存权威清单：两步之间出的事由 _finish_committed 按日志补齐。"""
        comp = tx["composition"]
        old_files = cur["composition"]["files"]
        self._phase(tx, "COMMITTED")
        content_changed = comp["contentDigest"] != cur["composition"]["contentDigest"]
        tx["outcome"], tx["evidence"], tx["equivalent"] = "COMMITTED", evidence, not content_changed
        tx["userState"] = self.user_state()   # 这次生效时用户数据与主题锁的快照：撤销时据此对账（只读）
        self._apply_commit(cur, tx)
        self._mark_activated(store, cur, tx)   # 生效标记先于权威清单落盘（写在前）
        store.write_tx(tx)
        fault("commit", "between", self.runtime)
        try:
            fault("manifest", "before", self.runtime)   # 清单没存上（盘满之类）的那一步：走下面「要人工推进」的结局
            store.save(cur)
        except OSError as exc:
            # 事务日志已是终态、权威清单没存上（盘满之类）：盘上是这次的字节、没有回滚，如实报「要人工推进」而不是笼统的失败
            raise Hot3Error("RECOVERY_REQUIRED", "事务 %s 已写进事务日志，但权威清单没有存上（%s）：盘上已是这次的字节、没有回滚；"
                            "排除故障后 --recover 会按事务日志补上这次切换" % (tx["txId"], exc), {"tx": tx["txId"]}) from exc
        fault("commit", "after", self.runtime)
        fault("manifest", "after", self.runtime)
        self._prune_tx_logs_if_large(store, cur)
        if content_changed:
            # 权威清单已切换：旧组合里没人再引用的对象现在就是垃圾（回滚按修订链重建产物，不读它们）
            freed = self._sweep_superseded(store, cur, old_files, revision_refs)
            if freed:
                tx["swept"] = freed
                store.write_tx(tx)
        if any(w["name"].endswith(".py") for w in tx["writes"]):
            try:   # 常驻闭包登记：主进程据此盯整条闭包，常驻进程的 ready 记录按它算加载摘要
                self.host.write_py_closure(self.runtime)
            except OSError as exc:
                self.log("常驻闭包登记没有写成（%s）：主进程只按入口与价表的 mtime 判断重启" % exc)
        # 兼容投影：旧工具仍按来源账认「这些字节是谁写进来的」；终态之后才写，失败不影响协议
        try:
            landed = {w["name"]: w["post"] for w in tx["writes"] if w["state"] == "ok" and w.get("post")}
            if landed:
                peers = {n: [cur["tasks"][t]["path"] for t in comp["files"][n].get("members", []) if t in cur["tasks"]]
                         for n in landed}
                self.host.record_origin(self.runtime, self.tool_dir, landed, tx["txId"], peers_by_file=peers)
        except OSError as exc:
            self.log("来源账投影没有写成（%s）：旧工具会把这批字节按基线甄别" % exc)
        return tx

    def _compensate(self, store, cur, tx, rt_lock_held=False):
        """失败补偿：本事务写过的文件按前镜像还原（磁盘仍是本事务的后镜像才还原，别的字节不动）；动过的业务域
        按还原后的字节重新发布，让监督核回到旧代。调用方持有部署锁。
        还原没做完分两种。盘上有既不是前镜像也不是后镜像的字节——对不上号，记 RECOVERY_REQUIRED 等人核对，不盲写。
        盘上的字节都对得上、只是还原这一步没写成（目标被占用、只读、瞬时的写盘错误）——不落终态、留在未决并记下
        incomplete，占用解除后 --recover（或下一次部署的未决闸）接着还原（落成终态的话 --recover 永远推不动）。
        rt_lock_held=True：调用方此刻已经拿着 runtime 同步锁（_prepare_and_activate 的写入阶段），重新发布不再取——
        这把锁不可重入，再取就是自己等自己。"""
        host = self.host
        self._phase(tx, "ABORTING")
        store.write_tx(tx)   # 开始补偿就落日志：补偿中途进程没了，接管者看得到已经走到这一步
        problems, restored = [], []
        for w in reversed(tx["writes"]):
            disk = disk_digest(self.runtime / w["name"])
            if w["state"] not in ("ok", "pending", "error") or disk == w.get("pre"):
                continue
            if disk != (w.get("post") or store_digest(tx, w)):
                problems.append({"name": w["name"], "expected": w.get("post"), "actual": disk, "retryable": False})
                continue
            if w.get("pre") is None:
                _unlink_retrying(self.runtime / w["name"])
                restored.append(w["name"])
            else:
                if w["name"] in host._VERIFY_PRODUCTS:
                    # 还原的也是转换产物：deploy_hot 的写盘闸只放行「本进程验过」的字节。旧代那一份按它自己的分片
                    # 重建原文、完整验证一遍（组合是纯函数：上一代的分片表就在权威清单里）。验不了就不硬写，进 problems
                    prior = (cur["composition"]["files"].get(w["name"]) or {})
                    if not _verify_product_bytes(host, store, w["name"], store.get(w["pre"]), prior.get("shards"), self.tool_dir):
                        problems.append({"name": w["name"], "expected": "restore",
                                         "actual": "unverified: 旧代产物没有可派生原文的分片表", "retryable": False})
                        continue
                step = {"name": w["name"], "work": store.get(w["pre"]), "run": store.get(w["post"]) if w.get("post") else None}
                state, detail = host.install_file(step, self.runtime, "hot3-rollback", time.strftime("%Y%m%d-%H%M%S"),
                                                  self._check_file)
                if state in ("ok", "rolled_back"):
                    restored.append(w["name"])
                else:
                    problems.append({"name": w["name"], "expected": "restore", "actual": state + ": " + str(detail)[:120],
                                     "retryable": state in RETRYABLE_RESTORE})
        tx["compensation"] = {"restored": restored, "problems": problems}
        if problems:
            if all(p["retryable"] for p in problems):
                tx["compensation"]["incomplete"] = ("还原没有写成：" + "；".join("%s（%s）" % (p["name"], p["actual"]) for p in problems))[:300]
                store.write_tx(tx)
                if tx["txId"] not in cur["pending"]:
                    cur["pending"].append(tx["txId"])
                store.save(cur)
                self.log("事务 %s 的失败补偿没有做完（%s）：留在未决，占用解除后 --recover 接着还原"
                         % (tx["txId"], tx["compensation"]["incomplete"][:120]))
                return tx
            self._phase(tx, "RECOVERY_REQUIRED")
            tx["outcome"] = "RECOVERY_REQUIRED"
            store.write_tx(tx)
            store.save(cur)
            return tx
        cur["pending"] = [t for t in cur["pending"] if t != tx["txId"]]
        owner = host.domain_owner(self._registry())
        groups = sorted({owner[w["name"]] for w in tx["writes"] if owner.get(w["name"]) and w["state"] in ("ok", "pending", "error")})
        published = [r for r in tx["ready"] if r.get("result") in ("PUBLISHED", "PUBLISHING")]
        republished = {}
        if published and self._live() is not None:
            rollback_id = "rb-" + tx["txId"][3:]
            with contextlib.ExitStack() as stack:
                if not rt_lock_held:
                    stack.enter_context(file_lock(self.runtime / "plugin-runtime.lock"))
                for row in published:
                    files = list(row["files"])
                    if all(bytes_digest(host.read_bytes(self.runtime / n)) == cur["composition"]["files"][n]["sha"] for n in files):
                        epoch = cur["epochs"][row["group"]] = self._next_epoch(cur, row["group"])
                        host._publish_domain_ready(self.runtime, row["group"], files, transaction_id=rollback_id,
                                                   epoch=epoch, source="rollback",
                                                   extra=self._manifest_extra(tx, cur["composition"]["vectorDigest"]))
                        republished[row["group"]] = "PUBLISHED"
            # 盘上回到旧代不等于主进程也回去了：回滚清单要监督核再来一拍才装配。有界地等它的结论，等不到就如实说
            # 「待确认」——不说「运行目录保持上一代」了事
            deadline = time.time() + min(max(self.wait, 0.0), ROLLBACK_CONFIRM_S)
            while any(state == "PUBLISHED" for state in republished.values()):
                evidence = host._read_gen_evidence(self.runtime)
                for group, state in list(republished.items()):
                    if state == "PUBLISHED":
                        outcome = host.domain_outcome(evidence, group, rollback_id)
                        if outcome is not None:
                            republished[group] = outcome
                if time.time() >= deadline or not any(state == "PUBLISHED" for state in republished.values()):
                    break
                time.sleep(0.05)
            for group, state in list(republished.items()):
                if state == "PUBLISHED":
                    republished[group] = "UNCONFIRMED"
            tx["compensation"]["republished"] = republished
        tx["outcome"] = "ROLLED_BACK"
        store.write_tx(tx)
        store.save(cur)
        return tx

    def _compensate_guarded(self, store, cur, tx, *, rt_lock_held=False):
        """跑失败补偿；补偿自己没做完时如实交还一个仍在未决的事务，不让异常穿到命令行那层。
        拿不到 runtime 同步锁（整包可信同步正占着）、还原时写盘出错都算没做完：此时文件可能已经写出去、又只还原了
        一部分，不能报成「这次没有写入任何文件」。事务不落终态、留在未决表里并记下原因，--recover（或下一次部署的
        未决闸）按日志与磁盘现状把它接着推完。"""
        try:
            return self._compensate(store, cur, tx, rt_lock_held=rt_lock_held)
        except Hot3Error:
            raise
        except (FileLockBusy, OSError, ValueError) as exc:
            cause = "%s: %s" % (type(exc).__name__, str(exc).strip() or "拿不到 runtime 同步锁（plugin-runtime.lock）")
            self._phase(tx, "RECOVERY_REQUIRED")
            tx.setdefault("compensation", {})["incomplete"] = cause[:300]
            if tx["txId"] not in cur["pending"]:
                cur["pending"].append(tx["txId"])
            store.write_tx(tx)
            store.save(cur)
            self.log("事务 %s 的失败补偿没有做完（%s）：留在未决，接管时接着还原与重新发布" % (tx["txId"], cause[:120]))
            return tx

    def _raise_after_compensation(self, tx, headline):
        """补偿之后按事务的真实状态报结局。「已按前镜像回滚」只在补偿做完、没有对不上的文件时才成立。"""
        recovery = tx.get("compensation") or {}
        if tx.get("outcome") != "ROLLED_BACK":
            problems = "；".join("%s（盘上 %s）" % (p.get("name"), str(p.get("actual"))[:70]) for p in recovery.get("problems") or [])
            cause = problems or recovery.get("incomplete") or "原因没有记下"
            raise Hot3Error("RECOVERY_REQUIRED",
                            headline + "，失败补偿没有做完：%s。事务 %s 留在未决，盘上的文件可能只按前镜像还原了一部分；"
                            "按 --status 核对后用 --recover 接管推进，不要手改" % (cause, tx["txId"]),
                            {"tx": tx["txId"], "recovery": recovery})
        return recovery

    def _disk_state(self, tx):
        """事务写过的文件此刻在盘上是什么状态。三处同一条判据——所有者自己的复核提交、接管、--recover 的干跑：
        foreign＝既不是前镜像也不是后镜像的文件（对不上号）；landed＝写过的文件都写成功、此刻全是后镜像；
        published＝就绪清单都发完了（没有停在 PUBLISHING 的）。盘上摘要每个文件只算一次。"""
        actual = {w["name"]: disk_digest(self.runtime / w["name"]) for w in tx["writes"]}
        foreign = [w["name"] for w in tx["writes"] if actual[w["name"]] not in (w.get("pre"), w.get("post"))]
        landed = all(w["state"] == "ok" and actual[w["name"]] == w.get("post") for w in tx["writes"])
        published = all(r.get("result") != "PUBLISHING" for r in tx.get("ready") or [])
        return foreign, landed, published, actual

    def _mark_recovery_required(self, store, tx, foreign, actual):
        """盘上的字节对不上前后镜像：不自动改写，留给人工核对（--recover 之后按此刻现状重新判定）。"""
        self._phase(tx, "RECOVERY_REQUIRED")
        tx["outcome"] = "RECOVERY_REQUIRED"
        tx["compensation"] = {"problems": [{"name": n, "actual": actual[n]} for n in foreign]}
        store.write_tx(tx)
        return tx

    def _finalize_locked(self, store, tx_id, fence, evidence=None, revision_refs=None):
        """复核后提交（调用方持有部署锁）：fence 仍是自己的才切换权威清单；业务域被明确拒绝的按前镜像补偿。
        fence 已经不是自己的：这个执行者被别的会话接管了（它被判成不在、接管者换了 fence）。不改写事务日志——
        那是接管者在推进的那一份；只把这个事实交给迟到的调用者。"""
        cur = store.load()
        tx = store.read_tx(tx_id)
        if tx is None:
            return tx
        if tx.get("outcome"):
            return self._finish_committed(store, cur, tx)
        if tx.get("fence") != fence:
            return tx
        if tx_id not in cur["pending"]:
            self._phase(tx, "RECOVERY_REQUIRED")
            tx["outcome"] = "RECOVERY_REQUIRED"
            tx["evidence"] = evidence
            store.write_tx(tx)
            return tx
        if evidence is not None:
            tx["evidence"] = evidence
        evidence = tx.get("evidence") or {}
        # 取证阶段是放锁做的：这期间整包可信同步、别的写方可能盖写过运行目录。提交之前重读盘——和接管路径同一条判据：
        # 写过的文件此刻既不是前镜像也不是后镜像，就仍然「对不上号」；恰好被人换回了前镜像，这次激活已经不在盘上，
        # 不切换清单，按前镜像补偿（补偿写的正是盘上现有的字节）
        foreign, landed, _published, actual = self._disk_state(tx)
        if foreign:
            return self._mark_recovery_required(store, tx, foreign, actual)
        if not landed:
            tx["linkedRecovery"] = {"replacedOnDisk": [w["name"] for w in tx["writes"] if actual[w["name"]] != w.get("post")]}
            return self._compensate_guarded(store, cur, tx)
        failed = [g for g, r in (evidence.get("domains") or {}).items()
                  if isinstance(r, dict) and (r.get("result") in DOMAIN_FAILED or r.get("state") == "FAILED")]
        python = evidence.get("python") if isinstance(evidence.get("python"), dict) else None
        if failed or (python or {}).get("state") == "FAILED":
            # 渲染端成功而 Python 或业务域失败：联动恢复——同一事务写过的文件全部按前镜像还原（T04）。回滚本身不提交
            # 任何清单、不写来源账，重试（同号或新号）都是一次干净的新事务，外部副作用不会重复
            tx["linkedRecovery"] = {"domains": failed, "python": bool(python and python.get("state") == "FAILED")}
            return self._compensate_guarded(store, cur, tx)
        return self._commit(store, cur, tx, tx.get("evidence"), revision_refs)

    def _takeover(self, store, cur, tx):
        """接管一个所有者已不在的未决事务（或人工处理过的「需恢复」事务）：换 fence（旧写者从此提交不了），按日志与
        磁盘现状幂等推进到终态。全程在部署锁内、不连调试端口——锁内禁止等 CDP，渲染端是否换新留给事后的 --verify。
        三件事决定走哪条路：盘上的字节对不对得上前后镜像（对不上仍然 RECOVERY_REQUIRED）；所有者是不是已经开始了
        失败补偿（是就接着补偿完——这件事务是被否定的，不能因为「文件都写完了」就当成成功提交）；写入与发布是不是
        都完成了（是才按此刻的回执提交）。"""
        was_required = tx.get("outcome") == "RECOVERY_REQUIRED"
        self._phase(tx, "TAKEOVER")
        tx["owner"] = owner_entry()
        tx["fence"] = secrets.token_hex(8)
        tx["leaseUntil"] = time.time() + LEASE_S
        store.write_tx(tx)
        phases = [p["phase"] for p in tx["phases"]]
        foreign, landed, published, actual = self._disk_state(tx)
        if foreign:
            return self._mark_recovery_required(store, tx, foreign, actual)
        if tx.get("outcome") in ("COMMITTED", "ROLLED_BACK"):
            return self._finish_committed(store, cur, tx)
        if was_required:
            # 曾经「对不上号」、人工处理之后盘上现状对得上前后镜像了：按此刻的现状重新判定走哪条路
            # （先落日志：后面的复核提交会重新读盘上的事务，不能让它再看到旧结局）
            tx["outcome"] = None
            tx["recheckedAt"] = time.time()
            store.write_tx(tx)
        if "ABORTING" in phases:
            return self._compensate_guarded(store, cur, tx)
        if landed and published and ("ACTIVATED" in phases or "COMMITTED" in phases):
            # 写入与发布都完成了、只差复核：按此刻的回执提交（业务域被拒会在这里补偿）
            if "ACTIVATED" not in phases:
                self._phase(tx, "ACTIVATED")
                store.write_tx(tx)
            self._no_probe, previous = True, self._no_probe
            try:
                evidence = self._collect_evidence(tx, wait=0)
            finally:
                self._no_probe = previous
            return self._finalize_locked(store, tx["txId"], tx["fence"], evidence)
        return self._compensate_guarded(store, cur, tx)

    def _settle_recovered(self, store, tx):
        """恢复把带请求号的事务推进到了「已提交」——接管者按盘上现状与回执提交，或终态已落、只差权威清单补齐：结果缓存在
        同一把锁内按事务日志补写（见 _cache_rebuilt）。不补的话，没有缓存的请求声明会一直钉着它的事务日志（裁日志时要留着
        给重放重建结果），要等谁同号重放才解钉；崩溃之后被人接管提交、却再也没人同号重试的请求，日志就永远留着。"""
        if not tx or tx.get("outcome") != "COMMITTED" or not tx.get("requestKey"):
            return
        self._cache_rebuilt(store, {"requestKey": tx["requestKey"], "requestId": tx.get("requestId")}, tx)

    def _cache_rebuilt(self, store, prior, tx):
        """结果缓存没写成的请求，按事务日志重建结果、补写进记录——恢复把事务推进到「已提交」之后，或重放时发现记录里没有
        可用的结果。写的是重建的原始结果并标成「重建的」（recovered）：它比执行者自己写的少几个对账字段，之后的重放照实报
        rebuilt；不写重放附加的字段，提交时刻取事务日志里的。执行者自己写的那份（字段更全）已经在就不盖——补写多半发生在
        锁外，可能和执行者锁内写缓存撞上。写不成不影响结局：下一次重放照旧按日志重建。"""
        try:
            latest = store.read_request(prior["requestKey"])
            if isinstance((latest or {}).get("result"), dict):
                return
            committed = ((tx.get("phases") or [{}])[-1].get("at")) or time.time()
            store.write_request(dict(latest or prior, state="COMMITTED", recovered=True, result=self._rebuild_result(tx),
                                     committedAt=committed))
        except Exception as exc:   # 日志字段残缺时重建会抛别的异常：别人的事务已经提交，不让本次命令以未分类错误失败
            self.log("请求 %s 的结果缓存没有按事务日志补上（%s: %s）：重放时按事务日志重建"
                     % (prior.get("requestId"), type(exc).__name__, exc))

    def _cache_missing(self, store, prior):
        """重放时发现记录里没有可用的结果（执行者在写缓存之前被杀）：事务日志还在就按它重建并补写，下一次重放不必再重建。"""
        try:
            tx = store.read_tx(prior["txId"]) if _TX_RE.fullmatch(str(prior.get("txId") or "")) else None
        except Hot3Error:
            return
        if tx is not None:
            self._cache_rebuilt(store, prior, tx)

    @staticmethod
    def _stale_revisions(gone):
        """这次组合要用的修订在进锁之前被回收收走：什么都没写，如实报过期。重新执行即可——同一份内容重新冻结还是同一个修订号。"""
        return Hot3Error("STALE", "修订在进锁之前被回收收走（这个任务之后又冻结了新的候选）：" + "、".join(gone)
                                + "；这次没有写入任何文件，重新执行即可", {"revisions": gone},
                         advice="重新执行同一条命令即可：同一份内容重新冻结还是同一个修订号。不用 --recover。")

    @staticmethod
    def _vanished_candidate(store, manifest, vector_change, meta):
        """本次发布刚冻结出来的候选修订还在不在盘上。只看「本任务的新候选」——权威清单里的修订受回收保护，不在就是真损坏，
        照旧由读修订的那一步报 CORRUPT。冻结之后在锁外等了很久（超过宽限期）、还没走到组合的那一段：候选已被并发运行的
        --gc --gc-apply 收走，不等它到读修订那一步报「修订清单缺失」把人引向数据损坏。返回被收走的修订（空列表＝都在）。"""
        if store.volatile:   # 干跑：修订只在内存里，盘上本来就没有
            return []
        task_id = meta.get("taskId")
        rev = (vector_change.get(task_id) or {}).get("rev") if meta.get("kind") == "deploy" and task_id else None
        if not rev or manifest["composition"]["tasks"].get(task_id) == rev:
            return []
        return [] if os.path.lexists(str(store.rev_path(task_id, rev))) else ["%s@%s" % (task_id[:8], rev)]

    # ---------- 向量事务（发布／撤销／停用／恢复共用）
    def _await_foreign(self, store, manifest, deadline):
        """锁外先等别的会话的在途事务到终态：它一提交基线就变，此刻组合是白算。没有等待窗（--wait 0）、所有者已不在、
        或者就是本会话的，原样交给锁内的未决闸处理。"""
        while self.wait > 0 and manifest is not None:
            waiting = []
            for tx_id in manifest["pending"]:
                tx = store.read_tx(tx_id)
                if tx is not None and not same_session(tx.get("owner"), session_id()) \
                        and owner_alive(tx.get("owner"), self.alive):
                    waiting.append(tx_id)
            if not waiting or time.time() >= deadline:
                break
            time.sleep(0.5)
            manifest = store.load()
        return manifest

    def _toolchain_check(self):
        """动盘之前的工具链自检：3.0 的协议靠 runtime_lock.publish_domain_ready 的 epoch／extra 两个参数发就绪清单。
        本树的 runtime_lock.py 还是旧版（例如只把协议文件拷进了一棵纯上游的树）时清单发不出去，事务必然走到补偿。
        在这里拦下：一个字节都不写，结局说清是工具与运行链不配。"""
        params = inspect.signature(self.host._publish_domain_ready).parameters
        takes = lambda key: key in params or any(p.kind is inspect.Parameter.VAR_KEYWORD for p in params.values())
        missing = [key for key in ("epoch", "extra") if not takes(key)]
        if missing:
            raise Hot3Error("ABORTED", "本树的 runtime_lock.publish_domain_ready 不接受 %s：部署工具与运行链不配（3.0 的协议要配 3.0 的 "
                            "runtime_lock.py），没有写入任何文件" % "、".join(missing))

    def _transact(self, store, manifest, vector_change, meta, *, dry_run=False, accept_drift=(),
                  request=None, intent=None, on_committed=None, rebuild=None):
        """vector_change: {taskId: {"rev", "previous", "candidate", "state"}}；meta 带 kind／subject／requestId／reason。
        request 是带 requestId 的请求（锁内认出已提交过就抛 _Replayed，带着原始结果返回）；intent 是依赖旧状态的
        操作意图（锁内复核）；on_committed 在提交之后、还拿着部署锁时被调用一次，返回值写进请求缓存；
        rebuild(最新清单) → (vector_change, meta, intent)：锁内发现本任务的活动修订在等锁期间变了（点名范围外的
        贡献得从新的活动修订沿用）时，按最新清单重做这次操作的规划再重算。
        返回 (composition, tx 或 None, manifest)；干跑只组合不写。"""
        host = self.host
        self._toolchain_check()
        registry = self._registry()
        last = None
        restarts = compose_retries = 0
        deadline = time.time() + max(0.0, self.wait)
        vector_change = dict(vector_change)
        sealed = False
        while True:
            manifest = self._await_foreign(store, store.load(), deadline)
            if manifest is None:
                raise Hot3Error("NOT_ADOPTED", "活动层不见了")
            vector = dict(manifest["composition"]["tasks"])
            for task_id, row in vector_change.items():
                if row.get("state") == "suspended" or not row.get("rev"):
                    vector.pop(task_id, None)   # 停用、或工作树已还原到分叉点（没有贡献了）
                else:
                    vector[task_id] = row["rev"]
            gone = self._vanished_candidate(store, manifest, vector_change, meta)
            if gone:
                raise self._stale_revisions(gone)
            revs = {t: store.read_rev(t, r) for t, r in vector.items()}
            ordered = ordered_revs(revs, host, self.tool_dir)
            for task_id, rev in ordered:
                for dep, want in (rev.get("depends") or {}).items():
                    if vector.get(dep) != want:
                        raise Hot3Error("BLOCKED_DEPENDENCY", "任务 %s 的修订依赖 %s@%s，而对方此刻的活动修订是 %s"
                                        % (task_id[:8], dep[:8], want, vector.get(dep)), {"chain": self._dependents(store, manifest, dep, want)})
            t0 = time.perf_counter()
            try:
                outcome = compose(store, host, manifest["baseline"], ordered, tool_dir=self.tool_dir, registry=registry,
                                  runtime_dir=self.runtime, node=self.node, prior=manifest["composition"]["files"],
                                  prior_build=manifest["composition"].get("build"))
            except Hot3Error as exc:
                outcome = {"ok": False, "error": exc, "conflicts": [], "checks": {}}
            self.timings["compose_ms"] = _ms(time.perf_counter() - t0)
            if not outcome["ok"]:
                if outcome.get("error") is not None and outcome["error"].code == "CORRUPT" and compose_retries < RETRY_LIMIT:
                    # 锁外的组合撞上了别的提交「随手收走」上一代产物（定下它的摘要和回读它之间隔了一段语法检查）：
                    # 重读清单重算。对象真缺的话重算还是 CORRUPT，有界重试之后照实报
                    compose_retries += 1
                    time.sleep(0.05 * compose_retries)
                    continue
                if outcome.get("error") is not None:
                    raise outcome["error"]   # 验证／构建／闭包不过：保留它自己的结局码
                advice = next((_ADVICE[c["kind"]] for c in outcome["conflicts"] if c.get("kind") in _ADVICE), None)
                if all(set(c.get("members") or []) <= {meta.get("taskId")} for c in outcome["conflicts"]):
                    advice = ("冲突另一方没有别的任务：是本任务自己的上一版贡献（工作树的分叉点已经包含了它的一部分——"
                              "rebase、合入主干或上游摘取之后）。先 --rollback／--suspend 退掉上一版再发，或从当前基线提交重新拉工作树")
                raise Hot3Error("CONFLICT", "候选修订与运行目录里的其它任务冲突，运行目录保持上一代",
                                {"conflicts": outcome["conflicts"]}, advice=advice)
            comp = outcome["composition"]
            if accept_drift and not sealed:
                sealed = True
                external = self._seal_drift(store, manifest, comp, accept_drift)
                if external is not None:
                    vector_change.update(external)
                    continue   # 接受的外部字节已是向量里的「外部字节」一方：带着它重新组合，组合才恒等于「基线＋向量」
            if dry_run:
                return comp, None, manifest
            if meta.get("kind") == "deploy" and "cap" not in self._cap_checked:
                # 保留上限闸（T11／04 写放大）只管会净增长的发布：回退类操作是在把对象库往小里收，超限时也必须放行
                self._cap_checked.add("cap")
                self._enforce_cap(store, manifest)
            try:
                tx = self._prepare_and_activate(store, manifest, comp, meta, vector_change, accept_drift,
                                                request=request, intent=intent)
            except _Restart as exc:
                last = exc
                restarts += 1
                if restarts >= RESTART_LIMIT:   # 别的发布一直在提交：有界重试后如实报 STALE
                    raise Hot3Error("STALE", "重试多次后活动代仍在前进：" + str(last))
                time.sleep(RESTART_PAUSE_S)   # 只让一拍，不指数退避：越等越久等于把排队最靠后的那一个饿死
                if rebuild is not None:
                    vector_change, meta, intent = rebuild(store.load())
                sealed = False   # 活动组合变了：外部字节的基（接受当时活动组合里的字节）要按新清单重新固化
                continue
            except _Wait as exc:
                if time.time() >= deadline:
                    raise exc.expired or Hot3Error("PENDING_TX", "等了 %d 秒上一个事务仍未到终态，这次没有写入任何文件" % self.wait)
                time.sleep(exc.delay)
                continue
            break
        fault("evidence", "before", self.runtime)   # 文件已落盘并发布，监督核的确认还没取
        t0 = time.perf_counter()
        evidence = self._collect_evidence(tx)
        self.timings["health_ms"] = _ms(time.perf_counter() - t0)
        fault("evidence", "after", self.runtime)    # 确认已取到，复核提交还没做
        revision_refs = self._revision_refs(store)   # 随手收走要用的「全部修订引用的对象」：取锁之前算，锁内不再读全部修订
        try:
            with host.deploy_lock(self.runtime, timeout=30.0):
                mine = tx["fence"]
                tx = self._finalize_locked(store, tx["txId"], mine, evidence, revision_refs)
                if tx is not None and tx.get("fence") != mine:
                    raise Hot3Error("TAKEN_OVER", "事务 %s 已由别的会话接管推进（本执行者被判定不在，fence 已换）：这里不再提交，"
                                    "运行目录落在哪一代以 --status 里这笔事务的记录为准" % tx["txId"], {"tx": tx["txId"]})
                if tx.get("outcome") == "COMMITTED":
                    # 提交之后的权威清单（紧急回退对可信栈的弹出已随切换一起落盘，见 _apply_commit）
                    latest = store.load()
                    manifest = latest
                    if on_committed is not None:
                        # fence 刚复核过、还拿着部署锁：只有真正的执行者在这里把结果写回请求记录
                        self._cache_request(store, dict(request, owner=tx["owner"], txId=tx["txId"]), on_committed(tx, latest))
                        self._compact_requests_if_large(store)
        except FileLockBusy as exc:
            # 文件已经落盘并发布，只差复核提交没拿到部署锁：如实说，不能落成「这次没有写入任何文件」。
            # 事务留在未决，接管时按监督核的回执把它推进到终态（生效，或业务域被拒时联动回滚）
            raise Hot3Error("PENDING_TX", "事务 %s 的文件已落盘并发布，但等了 30 秒没拿到部署锁来复核提交：事务留在未决，"
                            "--recover（或下一次部署的未决闸）会按监督核的回执把它推进到终态" % tx["txId"],
                            {"tx": tx["txId"]}) from exc
        return comp, tx, manifest

    def _seal_drift(self, store, manifest, comp, accept_drift):
        """显式接受某文件的外部字节，固化成向量里「外部字节」这一方的修订：基＝接受当时活动组合里这个文件的字节，
        新＝盘上的外部字节，排在全部任务之后。于是组合仍是「基线＋向量」的纯函数：之后任何重组（别的任务发布、
        停用、恢复）都把这份差异三方移植到当时的组合上（只在当次事务里改组合的话，下一次重组就会把已接受的热修丢掉）。差异只记外部字节自己改了什么：不把当次在途任务的改动包进来，否则那个任务停用之后
        它的改动会借热修复活。先试一次三方移植（盘上字节 × 候选），冲突即阻断。
        转换产物（overlay.js 等）拿不出分片原文：明确阻断，不静默跳过，也不拿重建的产物盖掉外部字节。
        返回要并入向量变更的「外部字节」条目；没有新接受的文件返回 None。"""
        ext = manifest["tasks"].get(EXTERNAL_TASK) or {}
        prior = store.read_rev(EXTERNAL_TASK, ext["rev"]) if ext.get("rev") else None
        delta = dict((prior or {}).get("delta") or {})
        changed, drifting, unsealable = False, False, []
        for name in accept_drift:
            if name not in comp["files"] or name not in manifest["baseline"]["files"]:
                disk = self.host.read_bytes(self.runtime / name) if name in comp["files"] else None
                if disk is not None and bytes_digest(disk) != comp["files"][name].get("sha"):
                    unsealable.append({"name": name, "actual": bytes_digest(disk), "why": "task-added",
                                       "whyText": "它是某个任务新增的文件（不在基线里），外部字节固化不进去"})
                continue
            current = manifest["composition"]["files"].get(name) or {}
            entry = comp["files"][name]
            disk = self.host.read_bytes(self.runtime / name)
            if disk is None or entry.get("sha") is None or entry.get("deleted"):
                if entry.get("deleted") and disk is not None and bytes_digest(disk) != current.get("sha"):
                    unsealable.append({"name": name, "actual": bytes_digest(disk), "why": "deleted-by-task",
                                       "whyText": "它在候选组合里已被任务删除，没有可移植的候选"})
                continue   # 组合里这个文件已被删除（基线文件留盘）：没有可移植的候选
            if bytes_digest(disk) == entry.get("sha"):
                continue   # 盘上就是候选的字节：没有漂移
            drifting = True
            if name in self.host._VERIFY_PRODUCTS or entry.get("kind") != "plain":
                raise Hot3Error("UNVERIFIABLE_PRODUCT", "%s 在运行目录里被外部改写：转换产物没有分片原文，--accept-drift 移植不了，"
                                "也不会拿重建的产物盖掉它；运行目录没有被动过" % name,
                                {"file": name, "drift": [{"name": name, "actual": bytes_digest(disk)}]},
                                _ADVICE["UNVERIFIABLE_PRODUCT"])
            if current.get("kind") != "plain" or not current.get("sha"):
                raise Hot3Error("EXTERNAL_WRITE", "%s 在运行目录里被外部改写，而活动组合里没有可作基的字节（已被任务删除、留在盘上）："
                                "先把它还原成活动组合，或人工处理" % name,
                                {"drift": [{"name": name, "actual": bytes_digest(disk)}]})
            base = store.get(manifest["baseline"]["files"][name]["sha"])
            ok, _disk_bytes, _merged = _merge3(self.host, disk, base, store.get(entry["sha"]))
            if not ok:
                raise Hot3Error("EXTERNAL_WRITE", "外部字节与候选在 %s 上重叠，三方移植不了；先人工合并" % name,
                                {"drift": [{"name": name, "actual": bytes_digest(disk)}]})
            fresh = store.put(disk)
            if (delta.get(name) or {}).get("new") != fresh or (delta.get(name) or {}).get("base") != current["sha"]:
                delta[name] = {"kind": "plain", "op": "modify", "base": current["sha"], "new": fresh}
                changed = True
        if unsealable:
            # 静默跳过的话命令会「成功」（退出码 3），漂移却还在，下一次部署照样被挡
            raise Hot3Error("EXTERNAL_WRITE", "--accept-drift 没法接受这些文件的外部字节，运行目录没有被动过：%s"
                            % "；".join("%s（%s）" % (row["name"], row["whyText"]) for row in unsealable),
                            {"drift": unsealable},
                            "要保留这些改动，把它们放进拥有这个文件的任务的工作树里发布；或者把文件还原成活动组合的那一份"
                            "（--status 能看到活动摘要）")
        if not changed:
            if drifting and ext.get("state") == "suspended":
                # 被停用的「外部字节」：盘上又是同一份热修。再接受一次就是重新启用它，不是空操作
                return {EXTERNAL_TASK: {"rev": ext["rev"], "previous": ext.get("rev"), "candidate": ext["rev"], "state": "active",
                                        "identity": dict(EXTERNAL_IDENTITY)}}
            return None
        body = {"schema": SCHEMA, "taskId": EXTERNAL_TASK, "fork": {"base": manifest["baseline"].get("commit")},
                "delta": delta, "products": {}, "depends": {}, "abi": ABI, "build": tool_fingerprint(self.host, self.tool_dir),
                "scope": sorted(delta)}
        body["rev"] = revision_name(store, EXTERNAL_TASK, body)
        body["frozenAt"] = int(time.time() * 1000)
        store.put_rev(body)
        return {EXTERNAL_TASK: {"rev": body["rev"], "previous": ext.get("rev"), "candidate": body["rev"], "state": "active",
                                "identity": dict(EXTERNAL_IDENTITY)}}

    @staticmethod
    def _epoch_of(manifest):
        """权威清单「走到哪了」的三元组：内容代次、向量摘要、组合版本号。前两个在 A1→A2→A1 之后会复原，
        组合版本号每次切换严增——等在中间的操作靠它发现清单换过。"""
        return (manifest["generation"], manifest["composition"]["vectorDigest"], int(manifest.get("compositionVersion") or 0))

    @staticmethod
    def _commit_hook(request, build):
        """带请求号的事务在锁内提交之后，当场把结果定形、写进请求记录（之后重放原样返回）。
        返回 (给 _transact 的 on_committed, 取已定形结果的函数)；没带请求号时是 (None, 恒返回 None 的函数)。"""
        box = {}
        if request is None:
            return None, (lambda: None)

        def on_committed(tx, latest):
            box["res"] = build(tx, latest)
            return box["res"]
        return on_committed, (lambda: box.get("res"))

    def _prepare_and_activate(self, store, manifest, comp, meta, vector_change, accept_drift, request=None, intent=None):
        host = self.host
        # 渲染端的「动盘之前」快照在取锁之前做：它是连调试端口的 node 子进程，锁内不起子进程（等锁期间别的发布若改了渲染端，
        # 进锁之后代次对不上会重算，这里的快照也随之重做）。窗口对账只拿它比页面集合，早一点取没有影响
        renderer_before = False
        touched_names = sum(self._changes(manifest["composition"]["files"], comp), [])
        if any(n in host.RENDERER_FILES for n in touched_names):
            renderer_before = self._probe_renderer()
        # 锁内不起子进程：下面几样都要起 ps／pgrep，取锁之前算好带进去
        own_start()
        python_before = self.pids() if any(n.endswith(".py") for n in touched_names) and self.pids is not None else None
        supervisor_before = (self._live() or {}).get("runtimeInstanceId")
        with contextlib.ExitStack() as stack:
            stack.enter_context(host.deploy_lock(self.runtime, timeout=30.0))
            cur = store.load()
            if self._epoch_of(cur) != self._epoch_of(manifest):
                raise _Restart("活动代在等部署锁期间前进了")
            if cur["pending"]:
                self._pending_gate(store, cur)
                if cur["pending"]:
                    raise _Wait()
                if self._epoch_of(cur) != self._epoch_of(manifest):
                    raise _Restart("接管未决事务后活动代前进了，按新基线重算")   # 接管可能提交了新一代：组合得重算
            if request is not None:
                # 重放判定先于重新解析目标与前置条件：这个请求已经提交过就带着原始结果回去，不再往下走
                replayed = self._request_locked(store, cur, request)
                if replayed is not None:
                    raise _Replayed(replayed)
            self._verify_intent(store, cur, intent)
            self._supersede_check(store, cur, meta)
            self._read_set(cur, comp, accept_drift)
            owner = host.domain_owner(self._registry())
            groups = sorted({owner[n] for n in comp["files"] if owner.get(n)
                             and cur["composition"]["files"].get(n, {}).get("sha") != comp["files"][n].get("sha")})
            gone = sorted("%s@%s" % (t[:8], r) for t, r in (comp.get("tasks") or {}).items()
                          if r and not os.path.lexists(str(store.rev_path(t, r))))
            if gone:
                # 冻结与进锁之间隔了一段（等锁）：期间这个任务又冻结出新的候选，上一份不再受保护、过了宽限期，被并发运行的
                # --gc --gc-apply 收走（回收在部署锁内跑：这里进了锁它就不会再变）。照常提交的话清单会指向一个不在的修订
                raise self._stale_revisions(gone)
            tx = self._reserve(store, cur, comp, meta, groups, vector_change, request=request, intent=intent)
            try:
                stack.enter_context(file_lock(self.runtime / "plugin-runtime.lock"))   # 统一先目标部署锁，再 runtime 同步锁
            except FileLockBusy:
                cur["pending"] = [t for t in cur["pending"] if t != tx["txId"]]
                tx["outcome"], tx["aborted"] = "ROLLED_BACK", "runtime sync lock busy"
                store.write_tx(tx)
                store.save(cur)
                raise Hot3Error("PENDING_TX", "运行目录正被整包可信同步占用（plugin-runtime.lock），这次没有写入任何文件",
                                {"tx": tx["txId"]})
            try:
                landed = self._activate(store, cur, tx, comp, renderer_before, python_before, supervisor_before)
            except (KeyboardInterrupt, SystemExit):
                if not tx.get("outcome"):
                    self._compensate_guarded(store, cur, tx, rt_lock_held=True)
                raise
            except BaseException as exc:
                # 这里还拿着 runtime 同步锁：补偿的重新发布不再取（见 _compensate）；补偿没做完也不能让原始错误把它盖过去
                if tx.get("outcome"):
                    raise
                self._compensate_guarded(store, cur, tx, rt_lock_held=True)
                headline = "写入或发布阶段出错（%s: %s）" % (type(exc).__name__, str(exc)[:160])
                self._raise_after_compensation(tx, headline)
                raise Hot3Error("ROLLED_BACK", headline + "，已按前镜像回滚，运行目录保持上一代",
                                {"tx": tx["txId"], "writes": tx["writes"], "cause": type(exc).__name__ + ": " + str(exc)[:200]}) from exc
            if not landed:
                tx = self._compensate_guarded(store, cur, tx, rt_lock_held=True)
                self._raise_after_compensation(tx, "有文件没有写成功")
                failed = [w["name"] + "（" + w["state"] + "）：" + w["detail"] for w in tx["writes"] if w["state"] != "ok"]
                # install_file 替换之后才发现字节不是自己的（verify／rollback_conflict／rollback_failed）：现场保留、不盲写
                kept = [w["name"] for w in tx["writes"] if w["state"] in ("verify", "rollback_conflict", "rollback_failed")]
                message = "有文件没有写成功，已按前镜像回滚：" + "；".join(failed)[:400]
                if kept:
                    message += "；" + "、".join(kept) + " 在替换后被外部改写，现场保留（下次部署会按 EXTERNAL_WRITE 点名它）"
                raise Hot3Error("ROLLED_BACK", message, {"writes": tx["writes"], "keptForeign": kept})
            return tx

    @staticmethod
    def _manifest_extra(tx, composition_digest):
        """进就绪清单的 3.0 字段：fence（本事务的 fencing token）、组合向量摘要、幂等键——监督核原样写进按事务的回执。"""
        return {"fence": tx["fence"], "composition": composition_digest, "requestId": tx.get("requestId") or tx["txId"]}

    def _hot_reload_off(self):
        """运行目录配置里显式 hot_reload:false（缺字段＝默认开；非布尔算损坏，不当关闭）。"""
        try:
            value = json.loads((self.runtime / "config.json").read_text(encoding="utf-8")).get("hot_reload")
        except (OSError, ValueError, AttributeError):
            return False
        return value is False

    def _receipt(self, tx_id):
        """监督核按事务写的回执（.main-gen/receipts/<事务>.json）；旧监督核不写回执，返回 None 走证据文件的弱判据。"""
        try:
            row = json.loads((self.runtime / ".main-gen" / "receipts" / (tx_id + ".json")).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return row if isinstance(row, dict) and row.get("transactionId") == tx_id else None

    def _wait_domain_receipt(self, row, tx, wait):
        """先等按事务的回执（监督核换代即写，配合就绪目录监听是毫秒级）；没有回执的旧监督核退回读 evidence.json。
        回执要过三道核对才算数：是现在这个宿主进程写的（实例号对得上）、是终态（忙时先给的 DEFERRED_BUSY、等文件的
        WAITING_FILES 都会被监督核随后改写，不当结论）、成功时它记的在用摘要等于这次清单的摘要。任何一道过不了都只是
        「待验证」，不是通过。"""
        tx_id = row["transactionId"]
        deadline = time.time() + max(0, wait)
        while True:
            after = self.host._read_gen_evidence(self.runtime)
            if self._hot_reload_off() or (after and (after.get("reload") or {}).get("allowed") is False):
                return "RESTART_REQUIRED", after, 0   # 热更显式关闭：监督核连清单都不看，文件留给重启装配
            receipt = self._receipt(tx_id)
            if receipt is not None:
                state = receipt.get("state")
                row["receipt"] = {k: receipt.get(k) for k in ("state", "generation", "epoch", "fence", "composition", "at")}
                if state in TRANSIENT_RECEIPTS:
                    row["transientReceipt"] = state
                    if wait and time.time() < deadline:
                        time.sleep(0.025)   # 非终态回执：监督核随后会改写它，接着等到终态或窗口结束
                        continue
                    return state, after, 0
                instance = after.get("runtimeInstanceId") if isinstance(after, dict) else None
                if not instance or not receipt.get("runtimeInstanceId"):
                    # 拿不到可比的宿主实例号（证据读不出／旧格式）：这张回执证明不了「现在这个宿主在用的就是它」，不当强证据
                    row["unverifiedReceipt"] = {"instance": receipt.get("runtimeInstanceId"), "state": state}
                    return None, after, 0
                if receipt["runtimeInstanceId"] != instance:
                    # 宿主换了 session（重启）：回执属于上一个宿主进程，只证明「曾成功」或「曾失败」，不证明现在仍有效——
                    # 旧证据不通用。曾失败：同一份字节被健康检查否过，宁可信其有，照失败补偿；曾成功：当前 session 在用的
                    # 摘要等于这次的清单才算仍有效，否则如实待验证
                    row["staleReceipt"] = {"instance": receipt.get("runtimeInstanceId"), "state": state}
                    if state in DOMAIN_FAILED:
                        return state, after, 0
                    expected = self.host.manifest_digest({"files": [{"name": n, "sha256": tx["composition"]["files"][n]["sha"]}
                                                                     for n in row["files"]]})
                    now = ((after.get("groups") or {}).get(row["group"]) or {}) if isinstance(after, dict) else {}
                    return ("ACTIVE" if now.get("state") == "ACTIVE" and now.get("digest") == expected else None), after, 0
                if state in self.host.DOMAIN_PASSED:
                    expected = self.host.manifest_digest({"files": [{"name": n, "sha256": tx["composition"]["files"][n]["sha"]}
                                                                     for n in row["files"]]})
                    if receipt.get("digest") and receipt["digest"] != expected:
                        # 回执里的在用摘要不是这次清单的：已被后续版本替代，或清单与换代不是同一份——「成功」不成立
                        row["digestMismatch"] = {"receipt": receipt["digest"], "expected": expected}
                        return None, after, 0
                return state, after, 0
            outcome, _after, elapsed = self.host.wait_domain(self.runtime, row["group"], tx_id, 0)
            if outcome is not None or wait == 0 or time.time() >= deadline:
                return outcome, after, elapsed
            time.sleep(0.025)

    def _supersede_check(self, store, cur, meta):
        """同任务只允许最新一次发布意图提交。定序靠任务级冻结序号（单调、不看时钟）：本候选冻结得比任务最新一次
        已激活的发布意图早，就是被替代的晚到候选，无写入。同一毫秒两次冻结、时钟回拨、睡眠唤醒都乱不了序；把工作树
        改回旧内容再发布是新的发布意图（冻结序号更大），照常通过。没有序号的旧数据才退回按时钟（修订的冻结时刻，
        同毫秒按修订号）——内容哈希不是时间先后，这条路只留给历史清单。"""
        if meta["kind"] != "deploy":
            return
        row = cur["tasks"].get(meta["taskId"])
        if row is None:
            return
        seq, active_seq = meta.get("freezeSeq"), row.get("activeSeq")
        if seq is not None and active_seq is not None:
            late = active_seq >= seq
        else:
            if not meta.get("rev") or not row.get("rev") or row["rev"] == meta["rev"]:
                return
            active = store.read_rev(meta["taskId"], row["rev"])
            late = (active.get("frozenAt") or 0, active["rev"]) >= (meta.get("frozenAt") or 0, meta["rev"])
        if late:
            raise Hot3Error("SUPERSEDED", "任务 %s 已有更新的发布意图在活动，本候选晚到，不倒退、无写入"
                            % meta["taskId"][:8],
                            {"active": row.get("rev"), "late": meta.get("rev"), "activeSeq": active_seq, "lateSeq": seq})

    # ---------- 公开动作
    def deploy(self, work_dir, *, reason, files=None, request_id=None, expect_revision=None, dry_run=False,
               depends=(), adopt=False, accept_drift=()):
        host = self.host
        t_start = time.perf_counter()
        self.timings = {}
        if request_id and not _valid_request_id(request_id):
            raise Hot3Error("ABORTED", "--request-id 只能含字母、数字、. _ -，最长 64 个字符，不能是 Windows 设备名（NUL、CON 之类）")   # 先于任务登记：非法参数不留任何文件
        store = self._store(dry_run)
        if store.load() is None:
            if not adopt:
                raise Hot3Error("NOT_ADOPTED", "这个运行目录还没有 hot3 活动层")
            adopted = self.adopt(work_dir, reason=reason, dry_run=dry_run)
            if dry_run:
                return adopted
        manifest = store.load()
        self._check_target(manifest)
        ident = task_identity(work_dir, create=not dry_run)
        if ident is None and dry_run:
            ident = task_identity(work_dir, transient=True)   # 干跑不落 UUID 文件：用一次性身份把组合算出来给人看
        if ident is None:
            raise Hot3Error("UNREGISTERED", "这个工作目录还没有任务身份；带 --reason 的真实部署会自动注册，干跑不注册")
        task = self._register(manifest, ident)
        task_id = ident["taskId"]
        hot, cold = self._scope(files, self._registry())
        deps = {}
        for ref in depends:
            dep_id, dep_row = self._resolve_task(manifest, ref)
            if not dep_row.get("rev"):
                raise Hot3Error("BLOCKED_DEPENDENCY", "依赖的任务 %s 还没有活动修订" % dep_id[:8])
            deps[dep_id] = dep_row["rev"]
        # 请求参数指纹只认业务参数的规范化形式：点名文件（排序）、显式 --expect-revision、依赖的任务（按任务号排序）、
        # 接受漂移的文件。--reason／--wait／--report-json／--dry-run 不进
        request = self._request(manifest, "deploy", task_id, request_id,
                                {"files": sorted(set(files)) if files is not None else None, "expectRevision": expect_revision,
                                 "depends": sorted(deps), "acceptDrift": sorted(set(accept_drift))}, ident=ident)
        done, replayed = self._request_fast(store, manifest, request)
        if done:
            replayed["cold"] = cold
            if dry_run:
                replayed["message"] = "干跑（不写盘）：这个 --request-id 已提交过，下面是它的原始结果 — " + replayed["message"]
            return replayed   # 重放不重新读工作树、不重新组合
        t0 = time.perf_counter()
        freeze_seq = None if dry_run else next_freeze_seq(store, task_id)   # 这一次发布意图的序号：先冻结的先记
        frozen = freeze_revision(store, host, work_dir, task_id, hot, depends=deps, tool_dir=self.tool_dir, log=self.log,
                                 freeze_seq=freeze_seq)
        self.timings["freeze_ms"] = _ms(time.perf_counter() - t0)
        scoped = set(hot)

        def plan(latest):
            """按一份权威清单定这次发布的向量变更、事务元数据与意图。点名范围只替换范围内文件的贡献：本任务先前发布过、
            这次不在点名范围里的文件，修订条目从「这份清单」的活动修订沿用——不沿用的话，一次「--files zusage.py」
            会把范围外的贡献静默退掉（点名时没改的文件看起来像「还原了」）。等锁期间活动修订变了就按新清单重做（rebuild）。"""
            row = latest["tasks"].get(task_id) or {}
            full = frozen
            if files is not None and row.get("rev"):
                prior_rev = store.read_rev(task_id, row["rev"])
                carried = {name: d for name, d in (prior_rev.get("delta") or {}).items() if name not in scoped}
                if carried:
                    full = prior_rev if frozen is None else _carry_revision(store, frozen, prior_rev, carried)
                    # 范围内没有增量、范围外还有贡献：修订原样不动（组合不变、不建代）
            target = full["rev"] if full else None
            view = self._task_view(task_id, row)
            change = {task_id: {"rev": target, "previous": row.get("rev"), "candidate": row.get("candidate") or target,
                                "state": "active", "identity": self._identity_fields(ident)}}
            meta = {"kind": "deploy", "taskId": task_id, "rev": target,
                    "frozenAt": full["frozenAt"] if full else int(time.time() * 1000),
                    "freezeSeq": freeze_seq, "reason": reason, "requestId": request_id, "subject": view}
            # 部署的意图：显式 --expect-revision 才设修订前置条件（否则同任务并发由「最新发布意图」那道闸裁决）；
            # 沿用来源（carryFrom）与工作树身份（两份副本同时首次部署时锁内只认一个）锁内都要复核
            intent = {"operation": "deploy", "subject": task_id, "freezeSeq": freeze_seq, "identity": self._identity_fields(ident),
                      "carryFrom": row.get("rev") if files is not None and row.get("rev") else None,
                      "affected": {task_id: {"from": self._task_stamp(latest, task_id), "expect": expect_revision,
                                             "checked": expect_revision is not None}}}
            return change, meta, intent, full, view

        def rebuild(latest):
            new_change, new_meta, new_intent, new_full, _view = plan(latest)
            moved = self._fork_moved(store, latest, task_id, latest["tasks"].get(task_id) or {}, new_full, work_dir)
            if moved is not None:
                raise _Finished(moved)   # 按新清单看，分叉点移动的判定有结论了：照它的结论返回
            return new_change, new_meta, new_intent

        change, meta, intent, full, task_view = plan(manifest)
        base = self._base_view(manifest)
        if expect_revision is not None and task.get("rev") != expect_revision:
            raise Hot3Error("STALE", "任务 %s 的活动修订是 %s，不是 --expect-revision 指定的 %s：无写入"
                            % (task_id[:8], task.get("rev"), expect_revision),
                            {"active": task.get("rev"), "expected": expect_revision})
        moved = self._fork_moved(store, manifest, task_id, task, full, work_dir)
        if moved is not None:
            moved["cold"] = cold
            self.timings["total_ms"] = _ms(time.perf_counter() - t_start)
            return moved
        if full is None and not task.get("rev") and not accept_drift:
            return result("NO_CHANGE", "相对分叉点没有部署增量（空计划不建代、不重写）", base=base, task=task_view,
                          cold=cold, timings=self.timings)
        if full is None and accept_drift:
            # 只是接受外部字节：本树相对分叉点没有要发布的增量。照常进事务（空向量变更＋固化外部字节），
            # 调用任务自己的贡献一个字节不动——按「空计划」返回的话热修固化不了；工作树干净的任务还会被当成
            # 「还原到分叉点」退掉自己的贡献
            change = {}
            meta = {"kind": "deploy", "taskId": task_id, "rev": None, "frozenAt": int(time.time() * 1000),
                    "freezeSeq": freeze_seq, "reason": reason, "requestId": request_id, "subject": task_view}
            intent = None

        def build(tx, latest):
            self.timings["lock_and_write_ms"] = _ms(time.perf_counter() - t0)
            self.timings["total_ms"] = _ms(time.perf_counter() - t_start)
            revision = (tx.get("vectorChange") or {}).get(task_id, {}).get("rev")
            res = _outcome_result(tx, tx["composition"], base, tx.get("subject") or task_view, revision, self.timings)
            if full is None and accept_drift:
                res["message"] += "；本次只固化了接受的外部字节，本任务的贡献没有变动"
            res["cold"] = cold
            if request is not None:
                res["request"] = self._request_view(dict(request, txId=tx["txId"]), (latest.get("tasks") or {}).get(task_id) or {},
                                                    tx.get("outcome") == "COMMITTED", latest)
            return res

        on_committed, committed = self._commit_hook(request, build)
        t0 = time.perf_counter()
        try:
            comp, tx, manifest = self._transact(store, manifest, change, meta, dry_run=dry_run, accept_drift=accept_drift,
                                                request=request, intent=intent, rebuild=rebuild, on_committed=on_committed)
        except _Replayed as replayed:
            replayed.result["cold"] = cold
            return replayed.result
        except _Finished as finished:
            finished.result["cold"] = cold
            self.timings["total_ms"] = _ms(time.perf_counter() - t_start)
            return finished.result
        if dry_run:
            self.timings["lock_and_write_ms"] = _ms(time.perf_counter() - t0)
            self.timings["total_ms"] = _ms(time.perf_counter() - t_start)
            diff = _changed_files(manifest["composition"], comp)
            return result("NO_CHANGE", "干跑：组合可成立，将改动 %d 个文件（未写入）" % len(diff),
                          base=base, task=task_view, revision=change.get(task_id, {}).get("rev"), composition=_comp_view(comp),
                          recovery={"willWrite": diff, "cold": cold}, timings=self.timings)
        # 已提交的结果在锁内就定了形并写进了请求记录（见 _transact）；其余结局在这里定形
        return committed() or build(tx, manifest)

    def rollback(self, ref, *, reason, to=None, expect_revision=None, with_dependents=False, request_id=None, dry_run=False):
        return self._vector_action("rollback", ref, reason=reason, to=to, expect_revision=expect_revision,
                                   with_dependents=with_dependents, request_id=request_id, dry_run=dry_run)

    def suspend(self, ref, *, reason, expect_revision=None, with_dependents=False, dry_run=False, request_id=None):
        return self._vector_action("suspend", ref, reason=reason, expect_revision=expect_revision,
                                   with_dependents=with_dependents, request_id=request_id, dry_run=dry_run)

    def resume(self, ref, *, reason, dry_run=False, request_id=None):
        return self._vector_action("resume", ref, reason=reason, request_id=request_id, dry_run=dry_run)

    def undo_last(self, *, reason, dry_run=False, request_id=None):
        """紧急回到上一可信组合：整个任务向量退回 trusted 栈顶（被否定的那代不进可信栈）。
        参与重算的是「当前任务 ∪ 可信组合里的任务」：可信组合里此刻被停用的任务重新激活，可信组合里没有、
        此刻却在活动的任务停用。修订只从冻结对象恢复，不读任何工作树；修订对象损坏即 CORRUPT、不提交残缺组合。"""
        store = self._store(dry_run)
        manifest = store.load()
        if manifest is None:
            raise Hot3Error("NOT_ADOPTED", "这个运行目录还没有 hot3 活动层")
        self._check_target(manifest)
        # 重放先于前置条件：紧急回退提交之后可信栈就弹出了一层（可能已空），同一条命令再跑一次必须是重放，
        # 不是「没有可退回的可信组合」
        request = self._request(manifest, "undo", None, request_id, {})
        done, replayed = self._request_fast(store, manifest, request)
        if done:
            return replayed
        stack = manifest.get("trusted") or []
        if not stack:
            raise Hot3Error("NO_PREVIOUS", "还没有可退回的可信组合（刚采纳、或已经退到底）", advice=(
                "这是紧急回退：可信栈里没有比当前更早的可信组合。只退单个任务用 --rollback <任务>；要移除某个任务的贡献用 "
                "--suspend <任务>；发布新修订直接部署。"))
        good = stack[-1]
        change = {}
        for task_id in sorted(set(manifest["tasks"]) | set(good["tasks"])):
            row = manifest["tasks"].get(task_id)
            if task_id in good["tasks"]:
                if row is None:
                    raise Hot3Error("CORRUPT", "可信组合引用的任务不在任务表里：" + task_id[:8], {"task": task_id})
                change[task_id] = {"rev": good["tasks"][task_id], "previous": row.get("rev"), "candidate": row.get("candidate"),
                                   "state": "active"}
            elif row.get("state") == "active":
                change[task_id] = {"rev": row.get("rev"), "previous": row.get("previous"), "candidate": row.get("candidate"),
                                   "state": "suspended"}
        trusted = {"generation": good["generation"], "verified": bool(good.get("verified"))}
        meta = {"kind": "undo", "reason": reason, "requestId": request_id, "subject": {"generation": good["generation"]}}
        intent = {"operation": "undo", "subject": None, "trustedGeneration": good["generation"],
                  "affected": {t: {"from": self._task_stamp(manifest, t), "checked": True} for t in change}}
        note = "" if trusted["verified"] else "；回到的这一代当时没有通过运行验证（仅落盘／待验证），按「上一代完整提交的组合」回退"

        def build(tx, latest):
            res = _outcome_result(tx, tx["composition"], self._base_view(latest), None, None, self.timings)
            res["recovery"] = dict(res.get("recovery") or {}, trusted=trusted)
            if tx.get("outcome") == "COMMITTED":
                res["message"] += note
                if request is not None:
                    res["request"] = self._request_view(dict(request, txId=tx["txId"]), {}, True, latest)
            return res

        on_committed, committed = self._commit_hook(request, build)
        t0 = time.perf_counter()
        try:
            comp, tx, manifest = self._transact(store, manifest, change, meta, dry_run=dry_run, request=request, intent=intent,
                                                on_committed=on_committed)   # 可信栈的弹出随提交落盘
        except _Replayed as replayed:
            return replayed.result
        self.timings["lock_and_write_ms"] = _ms(time.perf_counter() - t0)
        if dry_run:
            return result("NO_CHANGE", "干跑：将回到第 %d 代的组合（未写入）" % good["generation"],
                          base=self._base_view(manifest), composition=_comp_view(comp),
                          recovery={"willWrite": _changed_files(manifest["composition"], comp), "trusted": trusted},
                          timings=self.timings)
        return committed() or build(tx, manifest)

    @staticmethod
    def _history(task):
        return [row["rev"] for row in task.get("history") or [] if isinstance(row, dict) and row.get("rev")]

    @classmethod
    def _older_revisions(cls, task):
        """这个任务比活动修订更老的、生效过的修订，按「第一次生效的先后」从近到远。活动修订本身不在（保留下来的）
        历史里——点名回到了被截断的中段——时，能证明比它更老的只有留下来的最老那一条；活动修订就是最老那条时没有更老的。"""
        history = cls._history(task)
        first = {}
        for rev in history:
            first.setdefault(rev, len(first))
        active = task.get("rev")
        if active in first:
            return sorted((rev for rev, order in first.items() if order < first[active]), key=lambda rev: -first[rev])
        if history and active != history[0]:
            return [history[0]]
        return []

    @classmethod
    def _previous_revision(cls, task):
        """不带 --to 时回滚到哪：这个任务的激活历史里、比活动修订更老的最近一个生效过的修订。连续回滚因此一步一步
        往回走（r3 → r2 → r1），不是在最近两版之间来回切换——早先 previous 指针记的是「刚离开的那一版」，
        撤销两次等于没撤销。更老按第一次生效的先后算：回滚到 r2 之后再撤销，去的是 r1，不是又回到 r3。
        没有激活历史（旧版清单）时退回 previous 指针。"""
        older = cls._older_revisions(task)
        if older:
            return older[0]
        return None if cls._history(task) else task.get("previous")

    def _joint_target(self, store, manifest, task_id, row, change):
        """联合撤销里依赖方回到哪：它自己生效过的、更老的修订里最近的一个，而且它声明的依赖在联合结果里都成立
        （依赖的修订得是这次联合回退给对方选的那个；排在它前面的依赖方同理）。早先取 previous 指针——那是
        「刚离开的那一版」：依赖方自己回滚过一次之后指针指着比现在更新的修订，联合回滚会把它往前推；
        依赖方的几个修订都依赖同一个对方修订时，又会被永远挡住。找不到兼容的返回 None。"""
        def provides(dep):
            if dep in change:
                return change[dep]["rev"] if change[dep].get("state", "active") == "active" else None
            target = manifest["tasks"].get(dep) or {}
            return target.get("rev") if target.get("state") == "active" else None
        for cand in self._older_revisions(row):
            rev = store.read_rev(task_id, cand)
            if all(provides(dep) == want for dep, want in (rev.get("depends") or {}).items()):
                return cand
        return None

    def _vector_action(self, kind, ref, *, reason, to=None, expect_revision=None, with_dependents=False,
                       request_id=None, dry_run=False):
        store = self._store(dry_run)
        manifest = store.load()
        if manifest is None:
            raise Hot3Error("NOT_ADOPTED", "这个运行目录还没有 hot3 活动层")
        self._check_target(manifest)
        task_id, task = self._resolve_task(manifest, ref)
        request = self._request(manifest, kind, task_id, request_id,
                                {} if kind == "resume" else
                                {"to": to, "expectRevision": expect_revision, "withDependents": bool(with_dependents)})
        done, replayed = self._request_fast(store, manifest, request)
        if done:
            return replayed   # 重放先于重新解析隐式目标与前置条件
        if expect_revision is not None and task.get("rev") != expect_revision:
            raise Hot3Error("STALE", "任务 %s 的活动修订是 %s，不是 --expect-revision 指定的 %s：无写入"
                            % (task_id[:8], task.get("rev"), expect_revision),
                            {"active": task.get("rev"), "expected": expect_revision})
        base = self._base_view(manifest)
        view = self._task_view(task_id, task)
        change = {}
        if kind == "rollback":
            if task.get("state") != "active":
                raise Hot3Error("ABORTED", "任务 %s 已停用：先 --resume 再回滚" % task_id[:8])
            target = to or self._previous_revision(task)
            if target is None:
                raise Hot3Error("NO_PREVIOUS", "任务 %s 没有更老的、生效过的修订可回退（首次发布的修订即最早）；要移除它的贡献用 --suspend"
                                % task_id[:8])
            store.read_rev(task_id, target)
            if target == task.get("rev"):
                return result("EQUIVALENT", "任务 %s 的活动修订已是 %s，无需回滚" % (task_id[:8], target), base=base, task=view)
            change[task_id] = {"rev": target, "previous": task.get("rev"), "candidate": task.get("candidate"), "state": "active"}
        elif kind == "suspend":
            if task.get("state") != "active":
                return result("EQUIVALENT", "任务 %s 已停用" % task_id[:8], base=base, task=view)
            change[task_id] = {"rev": task.get("rev"), "previous": task.get("previous"), "candidate": task.get("candidate"),
                               "state": "suspended"}
        else:
            if task.get("state") == "active":
                return result("EQUIVALENT", "任务 %s 本就在活动" % task_id[:8], base=base, task=view)
            change[task_id] = {"rev": task.get("rev"), "previous": task.get("previous"), "candidate": task.get("rev"),
                               "state": "active"}
        chain = self._dependents(store, manifest, task_id, task.get("rev")) \
            if kind in ("rollback", "suspend") and task.get("rev") else []
        if chain and not with_dependents:
            raise Hot3Error("BLOCKED_DEPENDENCY", "%s 任务 %s@%s 会被 %d 个依赖它的活动修订挡住：它们不会自动降级"
                            % ("撤销" if kind == "rollback" else "停用", task_id[:8], task.get("rev"), len(chain)),
                            {"chain": chain})
        for item in chain:
            row = manifest["tasks"][item["task"]]
            if kind == "suspend":
                change[item["task"]] = {"rev": row.get("rev"), "previous": row.get("previous"), "candidate": row.get("candidate"),
                                        "state": "suspended"}
                continue
            back = self._joint_target(store, manifest, item["task"], row, change)
            if back is None:
                raise Hot3Error("BLOCKED_DEPENDENCY", "依赖方 %s 没有与联合结果兼容的更老修订，联合事务无法成立：它生效过的更老"
                                "修订要么没有、要么都依赖这次要退掉的修订；先单独处理依赖方，再撤销本任务" % item["task"][:8],
                                {"chain": chain})
            change[item["task"]] = {"rev": back, "previous": row.get("rev"), "candidate": row.get("candidate"), "state": "active"}
        meta = {"kind": kind, "taskId": task_id, "reason": reason, "requestId": request_id, "subject": view,
                "resultExtra": {"joint": sorted(change), "dependents": [c["task"] for c in chain]}}
        # 意图：这次操作发起时每个受影响任务（本任务与联合事务里的依赖方）的状态。锁内逐个复核——同任务换了修订、
        # 任何一个被牵动的任务变了、甚至换了又换回来，都过期；没有显式 --expect-revision 也记隐式前置条件
        intent = {"operation": kind, "subject": task_id,
                  "affected": {t: {"from": self._task_stamp(manifest, t), "checked": True} for t in change}}
        if expect_revision is not None:
            intent["affected"][task_id]["expect"] = expect_revision

        def build(tx, latest):
            self.timings["lock_and_write_ms"] = _ms(time.perf_counter() - t0)
            res = _outcome_result(tx, tx["composition"], base, view, change[task_id]["rev"], self.timings)
            res["recovery"] = {"joint": sorted(change), "dependents": [c["task"] for c in chain]}
            if request is not None:
                res["request"] = self._request_view(dict(request, txId=tx["txId"]), (latest.get("tasks") or {}).get(task_id) or {},
                                                    tx.get("outcome") == "COMMITTED", latest)
            if kind in ("rollback", "suspend"):
                # R07：被撤销的那次生效之后，用户更新过配置、账号或卸载／切换过主题——新用户数据与主动动作全部保留，
                # 撤销只动代码文件；这里如实对账给用户看（主题回退要走面板的回滚，部署工具不碰主题存储）。
                # 那次生效时的快照记在任务条目里；旧版清单没有这份凭据时才去扫事务日志
                recorded = (task.get("activated") or {}).get("userState")
                if recorded is None and task.get("rev"):
                    recorded = (self._tx_for_rev(task_id, task["rev"]) or {}).get("userState")
                res["userState"] = self._user_state_view(recorded, self.user_state())
            return res

        on_committed, committed = self._commit_hook(request, build)
        t0 = time.perf_counter()
        try:
            comp, tx, manifest = self._transact(store, manifest, change, meta, dry_run=dry_run, request=request, intent=intent,
                                                on_committed=on_committed)
        except _Replayed as replayed:
            return replayed.result
        self.timings["lock_and_write_ms"] = _ms(time.perf_counter() - t0)
        if dry_run:
            return result("NO_CHANGE", "干跑：%s 可成立，将改动 %d 个文件（未写入）" % (kind, len(_changed_files(manifest["composition"], comp))),
                          base=base, task=view, composition=_comp_view(comp),
                          recovery={"willWrite": _changed_files(manifest["composition"], comp), "joint": sorted(change)},
                          timings=self.timings)
        return committed() or build(tx, manifest)

    # ---------- 只读诊断
    def status(self):
        """只读：目标身份、代次、活动向量、任务表、drift、未决事务、待重启原因。不注册任务、不建任何状态。"""
        host = self.host
        store = self._store(False)
        manifest = store.load()
        if manifest is None:
            return {"adopted": False, "targetId": target_identity(self.runtime),
                    "legacyOrigin": sorted(Path(wt).name for wt in host.read_origin(self.runtime))}
        drift = self._drift(manifest)
        pending = []
        for tx_id in manifest["pending"]:
            tx = store.read_tx(tx_id) or {}
            pending.append({"tx": tx_id, "kind": tx.get("kind"), "outcome": tx.get("outcome"),
                            "phase": (tx.get("phases") or [{}])[-1].get("phase"), "owner": (tx.get("owner") or {}).get("pid"),
                            "ownerAlive": owner_alive(tx.get("owner"), self.alive),
                            "writes": [w["name"] for w in tx.get("writes", [])]})
        marker, others = host.marker_state(self.runtime, list(manifest["composition"]["files"]))
        return {"adopted": True, "targetId": manifest["targetId"], "generation": manifest["generation"],
                "vectorDigest": manifest["composition"]["vectorDigest"], "contentDigest": manifest["composition"]["contentDigest"],
                "baseline": {"digest": manifest["baseline"]["digest"], "commit": manifest["baseline"].get("commit"),
                             "sealed": manifest["baseline"].get("sealed", [])},
                "order": manifest["composition"]["order"],
                "tasks": [self._task_view(t, r) for t, r in sorted(manifest["tasks"].items(), key=lambda kv: kv[1].get("label") or "")],
                "candidates": self._pending_candidates(store, manifest),
                "drift": drift, "pending": pending, "restartMarker": marker, "restartOtherFiles": others,
                "epochs": dict(sorted(manifest["epochs"].items())), "head": manifest.get("head"),
                "theme": (self.user_state() or {}).get("theme"), "themeTracked": self.theme_root is not None}

    @staticmethod
    def _pending_candidates(store, manifest):
        """各任务尚未激活的最新候选（latestCandidate）：含还没登记进权威清单、发布被挡下的任务。"""
        out = {}
        ids = set(manifest["tasks"])
        try:
            ids.update(path.stem for path in (store.root / "candidates").glob("*.json"))
        except OSError:
            pass
        for task_id in ids:
            cand = store.read_candidate(task_id)
            if cand and cand["rev"] != manifest["tasks"].get(task_id, {}).get("rev"):
                out[task_id] = cand["rev"]
        return out

    def _task_added_names(self, store, manifest):
        """任务带进运行目录、又不在基线里的文件名（各任务修订里的新增条目）。组合里已经没有、盘上还在的就是孤儿。"""
        names = set()

        def walk(node):
            if isinstance(node, dict):
                for key, value in node.items():
                    if key == "delta" and isinstance(value, dict):
                        names.update(name for name, d in value.items() if isinstance(d, dict) and d.get("op") == "add")
                    else:
                        walk(value)
            elif isinstance(node, list):
                for value in node:
                    walk(value)
        for task_id, rev in manifest_revisions(manifest):
            if _REV_RE.fullmatch(rev):
                try:
                    walk(store.read_rev(task_id, rev))
                except Hot3Error:
                    continue
        return names

    def _drift(self, manifest):
        rows = []
        for name, entry in sorted(manifest["composition"]["files"].items()):
            disk = disk_digest(self.runtime / name)
            if disk != entry.get("sha") and not (entry.get("deleted") and self._kept_baseline(manifest, name, disk)):
                rows.append({"name": name, "expected": entry.get("sha"), "actual": disk})
        # 任务新增的文件随贡献退栈后本该从盘上移除；还在的就是协议看不见的孤儿（新版之前留下的），照实点名
        for name in sorted(self._task_added_names(self._store(False), manifest)):
            if name in manifest["composition"]["files"]:
                continue
            disk = disk_digest(self.runtime / name)
            if disk is not None:
                rows.append({"name": name, "expected": None, "actual": disk, "orphan": True})
        return rows

    def conflicts(self):
        """只读：每个任务把最新候选换进向量做 shadow 组合，列出冲突单元与依赖阻断；另列未登记的来源账工作目录。"""
        host = self.host
        store = self._store(False)
        manifest = store.load()
        if manifest is None:
            return {"adopted": False, "conflicts": []}
        rows = []
        known = dict(manifest["tasks"])
        try:   # 还没登记进权威清单的任务（它的发布被冲突挡下了）也带着候选：按候选记录点名
            for path in sorted((store.root / "candidates").glob("*.json")):
                known.setdefault(path.stem, {"state": "active", "label": "(未登记)", "rev": None})
        except OSError:
            pass
        for task_id, task in sorted(known.items()):
            cand = (store.read_candidate(task_id) or {}).get("rev") or task.get("candidate")
            if task.get("state") != "active" or not cand or cand == task.get("rev"):
                continue
            vector = dict(manifest["composition"]["tasks"])
            vector[task_id] = cand
            revs = {t: store.read_rev(t, r) for t, r in vector.items()}
            ordered = ordered_revs(revs, host, self.tool_dir)
            outcome = compose(Store(self.runtime, memory={}), host, manifest["baseline"], ordered, tool_dir=self.tool_dir,
                              prior=manifest["composition"]["files"], prior_build=manifest["composition"].get("build"),
                              registry=self._registry(), runtime_dir=self.runtime, node=self.node, check_syntax=False)
            row = {"task": self._task_view(task_id, task), "candidate": cand,
                   "conflicts": outcome["conflicts"], "ok": outcome["ok"]}
            if outcome["ok"]:
                row["wouldWrite"] = _changed_files(manifest["composition"], outcome["composition"])
            rows.append(row)
        return {"adopted": True, "candidates": rows, "drift": self._drift(manifest)}

    def verify(self):
        """只读复核：可达对象完整、磁盘投影等于活动组合、业务域在用代的摘要等于组合、未决事务。"""
        host = self.host
        store = self._store(False)
        manifest = store.load()
        if manifest is None:
            return result("NOT_ADOPTED", "这个运行目录还没有 hot3 活动层")
        problems, where, reachable = [], set(), set()
        for attempt in range(3):
            problems = []
            # 可达对象＝权威清单＋盘上全部修订（可撤销链：活动、上一个、候选都在）＋未决事务引用的对象。
            # 只查活动修订的话，回滚链或停用任务引用的对象丢了照样 PASS，等到 --rollback 才 CORRUPT
            manifest = store.load()
            reachable = object_refs(manifest)
            where = {"store.json"}
            for path in retained_rev_paths(store):
                row = store.read_json(path)
                if row is None:
                    continue
                where.add(str(path.relative_to(store.root)))
                object_refs(row, reachable)
            # 未决事务日志引用的前后镜像必须齐（接管与补偿要读）；终态事务日志只是历史，它引用的上一代产物已随提交收走
            for tx_id in manifest["pending"]:
                row = store.read_tx(tx_id)
                if row is None:
                    problems.append({"kind": "MISSING_TX_LOG", "tx": tx_id})
                    continue
                where.add("tx/" + tx_id + ".json")
                object_refs(row, reachable)
            for sha in sorted(reachable):
                if not store.has(sha):
                    problems.append({"kind": "MISSING_OBJECT", "sha": sha})
            # 清单引用的修订文件本身也必须在：只查盘上有的修订，清单指向一个不在了的修订时照样 PASS
            referenced = manifest_revisions(manifest) | pending_revisions(store, manifest, strict=False)
            for task_id, rev in sorted(referenced):
                if store.read_json(store.rev_path(task_id, rev)) is None:
                    problems.append({"kind": "MISSING_REVISION", "task": task_id, "rev": rev})
            if not problems:
                break
            # verify 不取锁：清单读在别人的提交之前、对象查在「提交后随手收走」之后，刚换下的上一代产物会被报成缺失。
            # 查到缺失就重读清单重算，连着几次都缺才算真缺
            time.sleep(0.05)
        self.log("verify：核对 %d 条记录引用的 %d 个对象" % (len(where), len(reachable)))
        drift = self._drift(manifest)
        domains = {}
        evidence = self.host._read_gen_evidence(self.runtime)
        live = self.host.live_supervisor(self.runtime, self.alive)
        owner = host.domain_owner(self._registry())
        for group, files in sorted(self._registry().items()):
            expected = host.manifest_digest({"files": [{"name": n, "sha256": manifest["composition"]["files"].get(n, {}).get("sha") or ""}
                                                       for n in files]})
            state = ((evidence or {}).get("groups") or {}).get(group) or {}
            ok = bool(live) and state.get("digest") == expected and state.get("state") == "ACTIVE"
            domains[group] = {"verified": ok, "activeDigest": state.get("digest"), "expected": expected,
                              "state": state.get("state"), "live": bool(live)}
        pending = [t for t in manifest["pending"]]
        verdict = ("CORRUPT" if problems else "RECOVERY_REQUIRED" if pending else "EXTERNAL_WRITE" if drift
                   else "PASS" if all(d["verified"] for d in domains.values()) else "UNVERIFIED")
        return result(verdict, {"CORRUPT": "可达对象缺失或损坏，或清单引用的修订文件不在", "RECOVERY_REQUIRED": "有未决事务",
                                "EXTERNAL_WRITE": "磁盘投影与活动组合不一致", "PASS": "活动组合完整、投影一致、业务域在用代摘要一致",
                                "UNVERIFIED": "对象与投影一致，但有业务域拿不到在用代摘要（宿主没开或是旧引导层）"}[verdict],
                      base=self._base_view(manifest), recovery={"problems": problems, "drift": drift, "domains": domains,
                                                                "pending": pending})

    # ---------- 分叉点移动（R05） ----------
    def _fork_moved(self, store, manifest, task_id, task, rev, work_dir):
        """本任务上一版修订冻结之后，工作树的分叉点变了（rebase／合入主干／上游摘取）。此时「相对新分叉点的增量」
        只是个线索：它可能已经不含被上游摘走的那部分。只有证明「上一版加过的每一行，候选组合里都还在」才按新候选走
        （无增量＝贡献已由基线或其他任务提供，退栈不改内容；有增量＝残差替换上一版）；证明不了就保持现状（FORK_MOVED）。
        返回 None 表示照常，否则是给调用方的结论。"""
        host = self.host
        prior = task.get("rev")
        if not prior or task.get("state") != "active":
            return None
        prior_rev = store.read_rev(task_id, prior)
        fork_now = rev["fork"]["base"] if rev else host.git_fork_base(work_dir)
        if not fork_now or (prior_rev.get("fork") or {}).get("base") == fork_now:
            return None   # 分叉点没变：相对分叉点的增量就是本任务的贡献（工作树还原到分叉点即退栈）
        contributed = _contribution_lines(store, prior_rev)
        vector = dict(manifest["composition"]["tasks"])
        if rev is None:
            vector.pop(task_id, None)   # 相对新分叉点没有增量：候选是「把本任务移出」
        else:
            vector[task_id] = rev["rev"]
        revs = {t: (rev if t == task_id and rev is not None else store.read_rev(t, r)) for t, r in vector.items()}
        ordered = ordered_revs(revs, self.host, self.tool_dir)
        outcome = compose(store, host, manifest["baseline"], ordered, tool_dir=self.tool_dir, registry=self._registry(),
                          runtime_dir=self.runtime, node=self.node, prior=manifest["composition"]["files"],
                          prior_build=manifest["composition"].get("build"))
        if not outcome["ok"]:
            return None   # 候选本身合不成：让正常路径去报它的冲突
        missing = _missing_lines(store, outcome["composition"]["files"], contributed)
        if not missing:
            return None   # 证明得了：照常
        summary = {name: {unit: lines[:4] for unit, lines in units.items()} for name, units in missing.items()}
        return result("FORK_MOVED",
                      ("工作树的分叉点从 %s 移到了 %s：%s" % (prior_rev["fork"]["base"][:10], fork_now[:10],
                       "相对新分叉点已没有增量，但运行目录里并没有上一版加过的全部内容" if rev is None
                       else "新候选不再包含上一版加过的全部内容")) + "；本任务的贡献保持现状（活动修订 %s），没有写入" % prior,
                      base=self._base_view(manifest), task=self._task_view(task_id, task), revision=prior,
                      advice=_ADVICE["FORK_MOVED"], timings=self.timings,
                      recovery={"fork": {"before": prior_rev["fork"]["base"], "now": fork_now}, "kept": prior,
                                "candidate": rev["rev"] if rev else None, "unproven": summary})

    # ---------- 回收 ----------
    def gc(self, *, apply=False, dry_run=False, grace_s=None, cap_mb=None):
        """两步回收。第一步（缺省）把此刻不可达的对象写进计划并记下各自第一次被判为不可达的时刻；第二步（apply）在
        部署锁内重算根集，只删「上一份计划里就有、进计划已满宽限期、此刻仍是垃圾、形状完好的自有对象」。
        活动组合、基线、生效过的修订（可撤销链）、任务最新的候选、未决事务引用的对象一律保留；终态事务日志与请求
        记录只是历史与回放用的报告，不钉住对象（上一代的转换产物在提交时已随手收走，漏网的由这里兜底）。根集算不出来
        （有记录损坏）就一个都不删。
        宽限期给无锁的写者留时间，按两个时刻里晚的那个算：进计划的时刻、最近一次被复用的时刻（Store.put 命已在库的
        对象会刷新它的修改时刻）。只看计划时刻的话，一个早就进了计划、之后又被某次冻结按内容复用的旧对象，在它写进
        修订之前就已经「满宽限期」，并发的 --gc --gc-apply 会把正在用的它删掉。删之前再看一眼修改时刻。
        修订不再「全部永久保留」：生效过的修订有激活标记（或仍被权威清单、候选、未决事务引用），永久保留；从未生效的
        修订——发布被挡下、又回滚掉的尝试留下的——过了宽限期连修订文件一起收走。否则每失败一次就永久多一份修订和它的
        对象，谁也回收不了。旧清单第一次在新版下提交时，把盘上已有的修订全部标记成生效过（不追溯、不误删）。
        记录有界：终态事务日志留 TX_KEEP 份，预留两步之间被杀留下的孤儿日志（没有结局、不在未决表里）过宽限期就清；
        请求记录的完整结果留 REQUEST_KEEP 份，更早的压成索引、索引留 REQUEST_INDEX_KEEP 份——完整结果回收之后，
        历史上的危险请求（撤销、停用）照样认得出来，不会被再执行一次。
        干跑不取部署锁：纯查看不该创建锁文件、也不该挡住正在进行的发布（看到的是无锁的一瞬，只作参考）。"""
        host = self.host
        store = self._store(False)
        grace = DEFAULT_GC_GRACE_S if grace_s is None else max(MIN_GC_GRACE_S, int(grace_s))

        def survey(manifest, limit):
            refs, objects, stale_tmp, odd = reachable_objects(store, manifest), *list_objects(store)
            now = time.time()
            plan_path = store.root / GC_PLAN
            plan = store.read_json(plan_path) if not plan_path.is_symlink() else None
            prior = dict((plan or {}).get("objects") or {}) if isinstance(plan, dict) else {}
            garbage = {sha: row for sha, row in objects.items() if sha not in refs}
            planned = {sha: prior.get(sha, now) for sha in garbage}   # 新面孔从现在起算；老面孔保留第一次的时刻
            total = sum(row["size"] for row in objects.values())
            view = {"objects": len(objects), "reachable": len(objects) - len(garbage), "garbage": len(garbage),
                    "garbageBytes": sum(row["size"] for row in garbage.values()), "totalBytes": total, "limitBytes": limit,
                    "overLimit": total > limit, "graceSeconds": grace, "oddEntries": odd[:16]}
            return refs, objects, stale_tmp, planned, view, plan_path, now

        if dry_run:
            manifest = store.load()
            if manifest is None:
                raise Hot3Error("NOT_ADOPTED", "这个运行目录还没有 hot3 活动层")
            self._check_target(manifest)
            limit = int((manifest.get("limits") or {}).get("objectStoreBytes") or DEFAULT_CAP_MB * 1048576)
            if cap_mb is not None:
                limit = int(cap_mb) * 1048576
            _refs, _objects, _tmp, planned, view, _path, _now = survey(manifest, limit)
            return result("NO_CHANGE", "干跑：%d 个对象，%d 个不可达（%d 字节）；没有写计划也没有删%s" %
                          (view["objects"], view["garbage"], view["garbageBytes"],
                           "；上限将是 %d MiB（没有写进权威清单）" % int(cap_mb) if cap_mb is not None else ""),
                          base=self._base_view(manifest), recovery=dict(view, apply=False, dryRun=True,
                          candidates=sorted(planned)[:64], limitChanged=False, records=dict(self._record_counts(store))))
        with host.deploy_lock(self.runtime, timeout=30.0):
            manifest = store.load()
            if manifest is None:
                raise Hot3Error("NOT_ADOPTED", "这个运行目录还没有 hot3 活动层")
            self._check_target(manifest)
            # 上限：干跑按「将会变成的上限」出视图，不落盘（「查看」全是只读）；真要改上限在干跑判定之后才写进权威清单
            limit = int((manifest.get("limits") or {}).get("objectStoreBytes") or DEFAULT_CAP_MB * 1048576)
            if cap_mb is not None:
                limit = int(cap_mb) * 1048576
            refs, objects, stale_tmp, planned, view, plan_path, now = survey(manifest, limit)
            if cap_mb is not None:
                manifest.setdefault("limits", {})["objectStoreBytes"] = int(cap_mb) * 1048576
                manifest["updatedAt"] = time.time()
                store.save(manifest)
            if not apply:
                store.write_json(plan_path, {"schema": SCHEMA, "objects": planned, "at": now, "generation": manifest["generation"]})
                return result("NO_CHANGE", "回收计划已写：%d 个不可达对象（%d 字节）；满 %d 秒宽限期后 --gc --gc-apply 才删" %
                              (len(planned), view["garbageBytes"], grace), base=self._base_view(manifest),
                              recovery=dict(view, apply=False, dryRun=False, candidates=sorted(planned)[:64],
                                            limitChanged=cap_mb is not None, records=dict(self._record_counts(store))))
            dead_revs = self._collect_dead_revisions(store, manifest, grace, now)
            if dead_revs:
                # 修订文件收走后它们引用的对象才不可达：重算根集与计划；这些对象的「进计划时刻」按修订文件的年龄算——
                # 它们随着这份修订早就没用了，不必再等一个宽限期
                refs, objects, stale_tmp, planned, view, plan_path, now = survey(manifest, limit)
                for dead in dead_revs:
                    for sha in dead["objects"]:
                        if sha in planned:
                            planned[sha] = min(planned[sha], dead["at"])
            deleted, kept, failed = [], [], []
            for sha in sorted(planned):
                row = objects.get(sha)
                if sha in refs or row is None:
                    continue   # 已经可达（候选激活／回滚把它接回来了），或已经不在了
                if now - planned[sha] < grace:
                    kept.append({"sha": sha, "why": "宽限期未满", "ageSeconds": int(now - planned[sha])})
                    continue
                if now - row["mtime"] < grace:
                    kept.append({"sha": sha, "why": "最近被复用（修改时刻还在宽限期内）", "ageSeconds": int(now - row["mtime"])})
                    continue
                if row["symlink"] or not row["regular"] or row["nlink"] != 1:
                    kept.append({"sha": sha, "why": "形状不是单链接常规文件（符号链接／被硬链接）：不碰，留人工核对"})
                    continue
                path = store.object_path(sha)
                try:
                    # 锁外的冻结者可能刚按内容复用了它（Store.put 会刷新修改时刻）：删之前再看一眼
                    if time.time() - os.lstat(str(path)).st_mtime < grace:
                        kept.append({"sha": sha, "why": "删除前刚被复用", "ageSeconds": 0})
                        continue
                except OSError:
                    continue
                why = _unlink_object(path)
                (failed if why else deleted).append({"sha": sha, "bytes": row["size"], **({"why": why} if why else {})})
            swept = []
            for path in stale_tmp:
                try:
                    if now - path.stat().st_mtime < grace:
                        continue
                    why = _unlink_object(path)
                except OSError:
                    why = "stat failed"
                (failed if why else swept).append(str(path.relative_to(store.root)) + ("" if not why else ": " + why))
            for sha in deleted:
                _fsync_dir(store.object_path(sha["sha"]).parent)
            pruned_tx = self._prune_tx_logs(store, manifest)
            requests = self._compact_requests(store, now)
            gone = {d["sha"] for d in deleted}
            remaining = {sha: when for sha, when in planned.items() if sha not in gone}
            store.write_json(plan_path, {"schema": SCHEMA, "objects": remaining, "at": now, "generation": manifest["generation"]})
            after = sum(row["size"] for sha, row in objects.items() if sha not in gone)
            done = deleted or swept or dead_revs or pruned_tx or requests.get("compacted") or requests.get("dropped")
            return result("ACTIVE" if done else "NO_CHANGE",
                          ("已回收 %d 个对象（%d 字节）、%d 个从未生效的修订、%d 份事务日志；请求记录压缩 %d 份、清理 %d 份"
                           % (len(deleted), sum(d["bytes"] for d in deleted), len(dead_revs), len(pruned_tx),
                              requests.get("compacted", 0), requests.get("dropped", 0))) if done
                          else "没有可删的对象（宽限期未满或都已可达）",
                          base=self._base_view(manifest),
                          recovery=dict(view, apply=True, dryRun=False, deleted=deleted[:256], swept=swept[:64], kept=kept[:256],
                                        failed=failed[:64], totalBytesAfter=after, overLimitAfter=after > limit,
                                        prunedTxLogs=pruned_tx[:64], prunedRevisions=dead_revs[:64], requests=requests))

    @staticmethod
    def _record_counts(store):
        """请求记录与事务日志的份数（回收视图用）：对象库之外，这两类是仅有的会随操作次数增长的记录。"""
        counts = {"requests": 0, "requestResults": 0, "tx": 0, "revs": 0}
        try:
            for entry in os.scandir(str(store.root / "requests")):
                if entry.name.endswith(".json"):
                    counts["requests"] += 1
            for path in sorted((store.root / "tx").glob("tx-*.json")):
                counts["tx"] += 1
            for path in sorted((store.root / "revs").rglob("*.json")):
                counts["revs"] += 1
        except OSError:
            pass
        return counts

    def _collect_dead_revisions(self, store, manifest, grace, now):
        """收走从未生效的修订文件：没有激活标记、不被权威清单／任务最新候选／未决事务引用、修订文件过了宽限期。
        清单还没有修订标记账（revMarkers）时一个都不动：那是新版之前的账，分不清哪些生效过。
        冻结者不取部署锁，可能在回收读到候选目录之后重新冻结出同一个修订（同一份内容是同一个修订号）：删之前
        把文件挪到旁边再看一眼修改时刻（_retire_file），刚被复用的放回去。"""
        if not manifest.get("revMarkers"):
            return []
        try:
            wanted = manifest_revisions(manifest) | pending_revisions(store, manifest)
            for path in sorted((store.root / "candidates").glob("*.json")):   # 任务最新的候选：没激活也留着
                row = store.read_json(path)
                if path.stem and isinstance(row, dict) and row.get("rev"):
                    wanted.add((path.stem, row["rev"]))
        except (OSError, Hot3Error):
            return []   # 候选或未决事务读不出：证明不了哪些没用上，一个都不删
        dead = []
        for tomb in sorted((store.root / "revs").glob("*/*" + COLLECTED_SUFFIX)):
            # 上一次收到一半进程没了留下的：挪过去之后才被复用（修改时刻还新）的放回原位，其余收走
            original = tomb.with_name(tomb.name[:-len(COLLECTED_SUFFIX)])
            try:
                if now - tomb.stat().st_mtime < grace and not os.path.lexists(str(original)):
                    os.rename(str(tomb), str(original))
                else:
                    os.unlink(str(tomb))
                    _fsync_dir(tomb.parent)
            except OSError:
                continue
        for path in retained_rev_paths(store):
            task_id, rev = path.parent.name, path.name[:-5]
            if (task_id, rev) in wanted or (path.with_name(rev + ACTIVATED_SUFFIX)).exists():
                continue
            try:
                age = now - path.stat().st_mtime
                if age < grace:
                    continue
                refs = object_refs(store.read_json(path) or {})
                if _retire_file(path, grace, now):
                    dead.append({"rev": rev, "task": task_id, "objects": sorted(refs), "at": now - age})
            except (OSError, Hot3Error):
                continue
        return dead

    @staticmethod
    def _compact_requests(store, now):
        """请求记录有界：完整结果只留最近 REQUEST_KEEP 份（按提交时刻），更早的压成索引——身份、事务号、指纹都在，
        重放时认得出「这个请求早就执行过」，只是拿不回完整结果（如实报无从确认，不重复执行）。索引本身留
        REQUEST_INDEX_KEEP 份、REQUEST_INDEX_KEEP_DAYS 天。提交时事务日志超量顺手裁的同一个触发点上也做，不等 --gc --gc-apply。"""
        rows = []
        try:
            paths = sorted((store.root / "requests").glob("*.json"))
        except OSError:
            return {}
        for path in paths:
            try:
                row = store.read_json(path)
            except Hot3Error:
                continue
            if isinstance(row, dict) and row.get("schema") == REQUEST_SCHEMA:
                rows.append((row.get("committedAt") or row.get("at") or 0, path, row))
        rows.sort(key=lambda item: item[0])
        full = [item for item in rows if isinstance(item[2].get("result"), dict)]
        compacted = 0
        for _at, path, row in full[:-REQUEST_KEEP] if len(full) > REQUEST_KEEP else []:
            try:
                store.write_request(dict(row, result=None, compacted=True))
                compacted += 1
            except OSError:
                pass
        def settled(row):   # 有了结果、或早已压成索引的记录
            return isinstance(row.get("result"), dict) or bool(row.get("compacted"))
        # 过了保留期的记录一律丢（回滚掉的请求留下的声明永远等不到结果，也在这里清）；没过期的只在超出索引上限时丢，
        # 而且只丢已落定的——没有落定的记录丢了，同一个请求号再来会被当成第一次执行
        stale = [item for item in rows if item[0] and now - item[0] > REQUEST_INDEX_KEEP_DAYS * 86400]
        ordered = [item for item in rows if settled(item[2])]
        stale += [item for item in ordered[:len(ordered) - REQUEST_INDEX_KEEP] if item not in stale] \
            if len(ordered) > REQUEST_INDEX_KEEP else []
        dropped = 0
        for _at, path, _row in stale:
            try:
                os.unlink(str(path))
                dropped += 1
            except OSError:
                pass
        if dropped:
            _fsync_dir(store.root / "requests")
        return {"compacted": compacted, "dropped": dropped}

    @staticmethod
    def _prune_tx_logs(store, cur, grace=DEFAULT_GC_GRACE_S):
        """事务日志有界：终态的只留最近 TX_KEEP 份（head 与未决的永不在内）；没有结局、又不在未决表里的孤儿日志——
        预留的两步（写日志、存清单）之间被杀留下的，从没动过盘——过了宽限期就清。日志只是取证与接管用的历史：
        提交后的回滚走修订链不走它；它引用的 pre／post 对象随之变成不可达，由后续回收计划收走。
        还没有结果缓存的请求记录指着的事务日志：已提交的不裁（重放要靠它重建原始结果）；没有成果的（已回滚、
        没走完的预留）照裁，裁之前把请求声明里「日志写过」的记号一起摘掉——否则之后重试会被当成无从确认。
        压成索引的记录不钉（重放只凭它认出「早已执行过」，用不着日志）；旧版请求记录指向的已提交日志一直留着
        （重放靠那份日志证明这个请求号的归属）。"""
        folder = store.root / "tx"
        if not folder.is_dir():
            return []
        unsettled, legacy = {}, set()   # 事务号 → (请求记录路径, 记录)：还没有结果缓存的请求声明；旧版请求记录指向的事务号
        try:
            for path in (store.root / "requests").glob("*.json"):
                try:
                    row = store.read_json(path)
                except Hot3Error:
                    continue
                if not isinstance(row, dict) or not row.get("txId"):
                    continue
                if row.get("schema") != REQUEST_SCHEMA:
                    # 旧版记录（requests/<requestId>.json，没有身份与参数）：日志被裁掉，这个请求号就会被当成第一次执行。
                    # 旧记录只有升级前的那一批、不再增长
                    if isinstance(row.get("result"), dict):
                        legacy.add(row["txId"])
                elif not isinstance(row.get("result"), dict) and not row.get("compacted"):
                    unsettled.setdefault(row["txId"], (path, row))
        except OSError:
            unsettled = None   # 请求目录读不出：证明不了哪些日志还有用，只清确定没有成果且超量的那些
        rows, pruned = [], []

        def retire(tx_id):
            """放掉一份没有成果的日志之前摘掉声明里的记号。声明改不了就不放这份日志（下一轮再试）。"""
            if unsettled is None or tx_id not in unsettled:
                return True
            record = unsettled[tx_id][1]
            if not record.get("logged"):
                return True
            try:
                store.write_request(dict(record, logged=False))
            except OSError:
                return False
            return True

        for path in folder.glob("*.json"):
            if path.is_symlink() or not _TX_RE.fullmatch(path.name[:-5]):
                continue
            tx_id = path.name[:-5]
            if tx_id == cur.get("head") or tx_id in cur["pending"]:
                continue
            try:
                row = store.read_json(path)
            except Hot3Error:
                continue   # 读不出的不动（verify 会报 CORRUPT）
            if not row:
                continue
            if not row.get("outcome"):
                if unsettled is not None and time.time() - path.stat().st_mtime >= max(grace, LEASE_S) and retire(tx_id):
                    try:
                        os.unlink(str(path))
                        pruned.append(tx_id)
                    except OSError:
                        pass
                continue   # 在途（所有者还活着）的预留窗口里日志还没有结局：宽限期把它和孤儿分开
            rows.append((((row.get("phases") or [{}])[-1].get("at") or 0), tx_id, path, row.get("outcome")))
        rows.sort(key=lambda item: item[:2], reverse=True)
        for _at, tx_id, path, outcome in rows[TX_KEEP:]:
            if outcome == "COMMITTED" and ((unsettled is not None and tx_id in unsettled) or tx_id in legacy):
                continue   # 重放要靠它重建原始结果：等这个请求有了结果缓存，或记录被压成索引／过保留期；旧版记录指向的一直留着
            if not retire(tx_id):
                continue
            try:
                os.unlink(str(path))
                pruned.append(tx_id)
            except OSError:
                pass
        if pruned:
            _fsync_dir(folder)
        return pruned

    def _enforce_cap(self, store, manifest):
        """写操作之前的保留上限闸：对象库超限先就地回收（只删过了宽限期的垃圾），仍超限则拒绝新写。"""
        limit = int((manifest.get("limits") or {}).get("objectStoreBytes") or DEFAULT_CAP_MB * 1048576)
        objects, _tmp, _odd = list_objects(store)
        total = sum(row["size"] for row in objects.values())
        if total <= limit:
            return None
        done = self.gc(apply=True)
        after = int((done.get("recovery") or {}).get("totalBytesAfter") or 0)
        if after > limit:
            raise Hot3Error("STORE_FULL", "对象存储 %d 字节超过保留上限 %d 字节，回收后仍超限：这次没有写入" % (after, limit),
                            {"totalBytes": after, "limitBytes": limit})
        self.log("对象库超限：已就地回收 %d 字节" % (total - after))
        return done

    # ---------- 监视（--watch） ----------
    def _input_fingerprint(self, work_dir, names):
        """本树已登记输入的指纹：热范围内每个文件的 (路径, 大小, mtime_ns)。只看分片与源码，不看生成物。"""
        host = self.host
        rows = []
        for name in sorted(names):
            spec = host._BUNDLE_SPECS.get(name)
            if spec:
                base = Path(work_dir) / spec[1]
                if not base.is_dir():
                    rows.append((name, -1, 0))
                    continue
                for path in sorted(base.rglob("*")):
                    if path.is_file() and "__pycache__" not in path.parts:
                        st = path.stat()
                        rows.append((name + ":" + str(path.relative_to(base)), st.st_size, st.st_mtime_ns))
            else:
                try:
                    st = (Path(work_dir) / host.source_rel(name)).stat()
                except OSError:
                    rows.append((name, -1, 0))
                    continue
                rows.append((name, st.st_size, st.st_mtime_ns))
        return tuple(rows)

    def watch(self, work_dir, *, files=None, reason="watch", interval=WATCH_INTERVAL_S, quiet=WATCH_QUIET_S, stop=None, on_batch=None):
        """--watch：按固定间隔看本树已登记输入有没有变。变了先等它静默（指纹相同且满 quiet 秒）——连续保存合成一批；
        一批就是一次普通的协议发布（冻结→组合→事务→取证），发布期间的新改动留到下一批，不和在途的抢。
        本工具只读工作树、只写运行目录，自己的写入不在监听面里；生成物（根目录的 overlay.js 等）不在输入清单里。
        stop() 为真时不再接新批：在途的一批做完（排空）才返回。返回每批的结果列表。"""
        store = self._store(False)
        manifest = store.load()
        if manifest is None:
            raise Hot3Error("NOT_ADOPTED", "这个运行目录还没有 hot3 活动层：--watch 之前先 --migrate")
        hot, _cold = self._scope(files, self._registry())
        if not hot:
            raise Hot3Error("ABORTED", "--watch 没有可监视的输入")
        last = self._input_fingerprint(work_dir, hot)
        self.log("watch 已启动：监视 %s 的 %d 个输入（间隔 %.2fs，静默 %.2fs）；Ctrl-C 排空在途批后退出" % (
            Path(work_dir).name, len(last), max(0.05, interval), quiet))
        batches, pending, quiet_since, retry_at, tried = [], None, time.time(), 0.0, None
        while True:
            if stop is not None and stop() and pending is None:
                break   # 关停可排空：没有在途的批才退
            time.sleep(max(0.05, interval))
            now = time.time()
            try:
                current = self._input_fingerprint(work_dir, hot)
            except OSError as exc:
                self.log("watch：读输入失败（%s），下一拍再看" % exc)
                continue
            if pending is None:
                if current != last:
                    pending, quiet_since = current, now   # 有变化：开始计静默
                elif retry_at and now >= retry_at and current == tried:
                    retry_at = 0.0
                    pending, quiet_since = current, now - quiet   # 只是锁被占（PENDING_TX）：输入没变也隔一会儿再试一次
                continue
            if current != pending:
                pending, quiet_since = current, now   # 还在变（保存风暴）：重新计静默
                continue
            if now - quiet_since < quiet:
                continue
            if stop is not None and stop():
                break   # 关停：静默够了但还没开始的一批不再开始
            tried, pending = pending, None   # 这一批发的是这份输入
            try:
                res = self.deploy(work_dir, reason=reason, files=files)
            except Hot3Error as exc:
                res = exc.as_result(timings=self.timings)
            self.timings = {}
            self._cap_checked.clear()   # 每批都是一次新的写操作：保留上限闸逐批过（长会话里对象库可能中途超限）
            last = self._input_fingerprint(work_dir, hot)   # 试过的输入不再自触发（成败都一样）：输入再变才有下一批
            res["watch"] = {"batch": len(batches) + 1, "at": time.time()}
            batches.append(res)
            if len(batches) > 8:   # 长会话内存有界：只留最近 8 份完整报告，更早的压成一行汇总
                old = batches[-9]
                batches[-9] = {k: old.get(k) for k in ("outcome", "kind", "message", "watch", "replayed")}
                batches[-9]["tx"] = {"txId": (old.get("tx") or {}).get("txId")}
            self.log("watch 第 %d 批：%s — %s" % (len(batches), res["outcome"], res["message"]))
            if res.get("outcome") == "PENDING_TX":
                retry_at = time.time() + WATCH_RETRY_S   # 另一个部署占着锁：这批没发出去，隔一会儿重试（输入不用再变）
            if on_batch is not None:
                on_batch(res)
        return batches

    def recover(self, *, dry_run=False):
        """把未决事务推进到终态：所有者仍在的不动；所有者已不在的按日志接管（干跑只报告将怎么做）。
        「需恢复」的事务也算：它停在那个结局是因为当时盘上的字节对不上前后镜像——人工处理之后，--recover 按此刻的
        现状重新判定（还是对不上就如实说，对得上就按回执提交或按前镜像补偿）——人工处理之后要有一条不改权威清单就能
        推进的路。"""
        store = self._store(dry_run)
        manifest = store.load()
        if manifest is None:
            raise Hot3Error("NOT_ADOPTED", "这个运行目录还没有 hot3 活动层")
        self._check_target(manifest)
        rows = []
        own_start()   # 接管要登记新的所有者：本进程的启动时刻在取锁之前问好（有别的会话的在途事务时，核对它的所有者仍要在锁内起一次 ps）
        with contextlib.ExitStack() as stack:
            if not dry_run:
                stack.enter_context(self.host.deploy_lock(self.runtime, timeout=30.0))
            cur = store.load()
            for tx_id in list(cur["pending"]):
                tx = store.read_tx(tx_id)
                if tx is None:
                    # 未决表里挂着、日志却不在：无从判断它写过什么，不自动改写，留在未决表里交人工核对
                    rows.append({"tx": tx_id, "action": "none", "why": "事务日志缺失，没有自动改写"})
                    continue
                outcome = tx.get("outcome")   # 推进之前先记下：推进会把结局写进同一份日志
                terminal = bool(outcome) and outcome != "RECOVERY_REQUIRED"   # 「需恢复」不算到头：按盘上现状重新判定
                alive = not same_session(tx.get("owner"), session_id()) and owner_alive(tx.get("owner"), self.alive)
                if alive and not same_session(tx.get("owner"), session_id()):
                    rows.append({"tx": tx_id, "action": "none", "why": "所有者仍在（PID %s）" % (tx.get("owner") or {}).get("pid")})
                    continue
                if dry_run:
                    # 与真接管同一判据：盘上的字节得对得上前后镜像；写入与发布都做完、盘上仍是本事务的后镜像才按回执提交；
                    # 已还原了一部分、发布没做完、或所有者已经开始失败补偿的走补偿；终态已落、只差权威清单跟上的只收尾
                    if terminal:
                        rows.append({"tx": tx_id, "action": "finish", "plan": "finish", "outcome": outcome})
                        continue
                    phases = [p["phase"] for p in tx["phases"]]
                    foreign, landed, published, _actual = self._disk_state(tx)
                    if foreign:
                        plan = "none：盘上的字节仍对不上前后镜像（%s），没有自动改写" % "、".join(foreign[:4])
                    elif "ABORTING" in phases or not ("ACTIVATED" in phases and landed and published):
                        plan = "compensate"
                    else:
                        plan = "commit"
                    rows.append({"tx": tx_id, "action": "takeover", "plan": plan})
                    continue
                done = self._finish_committed(store, cur, tx) if terminal else self._takeover(store, cur, tx)
                self._settle_recovered(store, done)
                rows.append({"tx": tx_id, "action": "finish" if terminal else "takeover", "outcome": done.get("outcome")})
                fresh = store.load()   # 接管已改写权威清单：拿最新的继续，绝不拿旧的覆盖回去
                cur.clear()
                cur.update(fresh)
        left = list(cur["pending"])
        verdict = "RECOVERY_REQUIRED" if left else "ROLLED_BACK" if any(r.get("outcome") == "ROLLED_BACK" for r in rows) else "ACTIVE"
        return result(verdict, ("仍有未决事务需要人工核对：%s" % "、".join(left)) if left else
                      ("未决事务已推进到终态" if rows else "没有未决事务"),
                      recovery={"txs": rows, "pending": left})


class _Wait(Exception):
    """别的会话的事务仍在途：放掉部署锁，在锁外等它到终态。delay 是再次进锁前在锁外停多久（秒）；
    expired 是等满等待窗时该报的结局（None 即 PENDING_TX）。"""

    def __init__(self, delay=0.1, expired=None):
        super().__init__(delay)
        self.delay = delay
        self.expired = expired


def tx_subject(tx):
    """事务作用的目标任务：新日志直接记着 taskId；早先的日志只在 subject（任务的报告视图）里带着它。
    紧急回退作用于整个向量，没有目标任务。"""
    subject = tx.get("taskId")
    if subject:
        return subject
    view = tx.get("subject")
    return view.get("taskId") if isinstance(view, dict) else None


def store_digest(tx, write):
    """写盘前就失败（语法／竞态／只读／占用）的条目没有后镜像：它的目标字节仍是事务组合里的那份。
    随贡献退栈被移除的任务新增文件不在候选组合里：目标就是「不在」，返回 None。"""
    return ((tx.get("composition") or {}).get("files") or {}).get(write["name"], {}).get("sha")


def meta_reason(tx):
    return (tx.get("reason") or "hot3")[:40]


def _page_label(url):
    return re.sub(r"[?#].*$", "", str(url or ""))[-80:]


def _comp_view(comp):
    """组合的报告视图：不带分片字节表，只带文件摘要与归属成员。"""
    return {"vectorDigest": comp["vectorDigest"], "contentDigest": comp["contentDigest"], "order": comp["order"],
            "tasks": dict(sorted(comp["tasks"].items())),
            "files": {n: {"sha": r.get("sha"), "kind": r["kind"], "members": r.get("members", []),
                          **({"legacy": True} if r.get("legacy") else {}), **({"deleted": True} if r.get("deleted") else {})}
                      for n, r in sorted(comp["files"].items())}}


def _changed_files(old, new):
    rows = []
    for name in sorted(set(old["files"]) | set(new["files"])):
        a, b = old["files"].get(name, {}), new["files"].get(name, {})
        if a.get("sha") != b.get("sha") or bool(a.get("deleted")) != bool(b.get("deleted")):
            rows.append({"name": name, "before": a.get("sha"), "after": b.get("sha"), "members": b.get("members", [])})
    return rows


def _outcome_result(tx, comp, base, task_view, rev, timings):
    """按事务终态与回执给出稳定结局：已生效／等效／离线／待验证／已回滚／需恢复。"""
    comp_view = _comp_view(comp)
    tx_view = {"txId": tx["txId"], "fence": tx["fence"], "phases": [p["phase"] for p in tx["phases"]],
               "writes": [{k: w[k] for k in ("name", "pre", "post", "state")} for w in tx["writes"]],
               "ready": tx["ready"], "equivalent": bool(tx.get("equivalent")), "compensation": tx.get("compensation"),
               "linkedRecovery": tx.get("linkedRecovery")}
    evidence = tx.get("evidence") or {}
    states = evidence.get("states") or []
    if not tx.get("outcome"):
        # 失败补偿没做完（拿不到 runtime 同步锁、还原时写盘出错）：事务仍在未决，盘上可能只还原了一部分——不是「已落盘待验证」
        cause = (tx.get("compensation") or {}).get("incomplete") or "原因没有记下"
        return result("RECOVERY_REQUIRED", "事务 %s 的失败补偿没有做完：%s。盘上的文件可能只按前镜像还原了一部分；事务留在未决，"
                      "--recover（或下一次部署的未决闸）按日志与磁盘现状接着推进" % (tx["txId"], cause), base=base, task=task_view,
                      revision=rev, composition=comp_view, tx=tx_view, evidence=evidence, timings=timings,
                      recovery=tx.get("compensation"))
    if tx.get("outcome") == "RECOVERY_REQUIRED":
        return result("RECOVERY_REQUIRED", "事务 %s 的日志与磁盘现状对不上，没有自动改写" % tx["txId"], base=base, task=task_view,
                      revision=rev, composition=comp_view, tx=tx_view, evidence=evidence, timings=timings,
                      recovery=tx.get("compensation"))
    if tx.get("outcome") == "ROLLED_BACK":
        linked = tx.get("linkedRecovery") or {}
        message = "事务 %s 已按前镜像回滚，运行目录保持上一代" % tx["txId"]
        if linked:
            message = ("事务 %s 联动恢复：渲染端已换到新字节，但 %s 没有起来——同一事务写过的文件全部按前镜像还原，"
                       "运行目录保持上一代" % (tx["txId"], "、".join((["常驻 Python"] if linked.get("python") else [])
                                                      + ["业务域 " + g for g in linked.get("domains") or []]) or "联动组"))
        republished = (tx.get("compensation") or {}).get("republished") or {}
        waiting = sorted(g for g, state in republished.items() if state not in ("ACTIVE", "NO_CHANGE"))
        if waiting:
            # 盘上回到旧代不等于主进程也回去了：回滚清单要监督核再来一拍才装配，没等到结论就如实说
            message += "；业务域 %s 回到旧代的清单已发、监督核尚未确认（%s）：热更关闭或窗口全部隐藏时会推迟，重启后装配，--verify 可核对" % (
                "、".join(waiting), "、".join("%s=%s" % (g, republished[g]) for g in waiting))
        return result("ROLLED_BACK", message, base=base, task=task_view,
                      revision=rev, composition=comp_view, tx=tx_view, evidence=evidence, timings=timings,
                      recovery=tx.get("compensation"))
    domains = (evidence.get("domains") or {}).values()
    # 待重启＝热更关闭或引导层待重启（文件已落盘、要人完全重启）；「没有运行中的主进程监督核」（PENDING_START）不算待重启，
    # 它归下面的离线结局：宿主没运行，下次启动自然装配，不必报得像出了问题
    deferred = [r for r in domains if isinstance(r, dict) and (r.get("result") == "RESTART_REQUIRED"
                or (r.get("result") == "DEFERRED_BUSY" and "热更" in str(r.get("reason") or "")))]
    if tx.get("equivalent"):
        outcome, message = "EQUIVALENT", "组合字节没有变化，只更新了归属成员（等效，不重载）"
    elif deferred and "FAILED" not in states:
        outcome, message = "RESTART_REQUIRED", "已落盘待重启：" + "；".join(
            "%s（%s）" % (r.get("group"), r.get("reason") or "热更新已关闭") for r in deferred)
    elif states and all(s == "VERIFIED" for s in states):
        outcome, message = "ACTIVE", "已生效：全部回执核对通过"
        if (evidence.get("hostSession") or {}).get("changed"):
            message += "（取证期间宿主换了 session：按当前 session 的在用摘要核对，上一个宿主进程的回执没有当作证据）"
        # 渲染端只要有一个窗口换到新摘要就算这一路通过（后台节流的窗口迟早会换），但「全部核对通过」不能说过头：
        # 还有窗口没换就如实报出几个已换、几个未换
        accounting = ((evidence.get("renderer") or {}).get("windows") or {})
        if accounting.get("pending"):
            message += "（渲染端只有部分窗口换到新摘要：%d 个已换、%d 个未换，见 evidence.renderer.windows）" % (
                len(accounting.get("verified") or []), len(accounting["pending"]))
    elif states and all(s in ("VERIFIED", "OFFLINE") for s in states):
        offline_only = [k for k in ("renderer", "python") if (evidence.get(k) or {}).get("state") == "OFFLINE"]
        outcome = "STAGED_OFFLINE"
        message = ("已落盘：宿主没有运行，下次启动装配" if not (evidence.get("supervisor") or (evidence.get("domains") or {}))
                   else "已落盘：宿主在运行，但取证通道不可达（调试端口没开／本平台查不了进程），生效情况待验证")
    else:
        outcome, message = "UNVERIFIED", "已落盘：部分回执待验证（见 evidence）"
    return result(outcome, message, base=base, task=task_view, revision=rev, composition=comp_view, tx=tx_view,
                  evidence=evidence, timings=timings)


# ---------- CLI ----------
def cli(host, args, target_dir, *, check=None, evidence=None, pids=None, alive=None):
    """新开关的统一入口。args 是 deploy_hot.main 解析后的 Namespace；返回 (退出码, 结果对象)。
    旧报告字段（schema_version／tool／files／domains／failed／blocked／exit_code）在这里补齐。"""
    action = args.hot3_action
    dry = bool(getattr(args, "dry_run", False))
    wait = int(getattr(args, "wait", 90))
    if evidence is None:   # 缺省用 deploy_hot 的真取证（--node 已接到它上面）；测试替身原样转交
        evidence = host.renderer_state
    if pids is None:
        pids = host.resident_pids
    co = Coordinator(host, target_dir, tool_dir=host.ROOT, node=getattr(args, "node", "node"), check=check,
                     evidence=evidence, pids=pids, alive=alive, port=int(getattr(args, "port", 9229)), wait=wait,
                     theme_root=getattr(args, "theme_root", None), log=getattr(args, "hot3_log", None))
    reason = getattr(args, "reason", None)
    try:
        if action == "watch":
            return _watch_cli(co, host, args)
        if action == "gc":
            res = co.gc(apply=bool(getattr(args, "gc_apply", False)), dry_run=dry,
                        grace_s=getattr(args, "gc_grace", None), cap_mb=getattr(args, "gc_cap_mb", None))
        elif action == "migrate":
            res = co.adopt(host.ROOT, reason=reason or "migrate", dry_run=dry, baseline_commit=getattr(args, "baseline", None))
        elif action == "status":
            data = co.status()
            res = result("NO_CHANGE", "运行目录还没有 hot3 活动层" if not data.get("adopted") else "活动层状态", recovery=data)
        elif action == "conflicts":
            res = result("NO_CHANGE", "冲突盘点", recovery=co.conflicts())
        elif action == "verify":
            res = co.verify()
        elif action == "recover":
            res = co.recover(dry_run=dry)
        elif action == "rollback":
            res = co.rollback(args.rollback, reason=reason or "rollback", to=getattr(args, "to", None),
                              expect_revision=getattr(args, "expect_revision", None),
                              with_dependents=bool(getattr(args, "with_dependents", False)),
                              request_id=getattr(args, "request_id", None), dry_run=dry)
        elif action == "suspend":
            res = co.suspend(args.suspend, reason=reason or "suspend", expect_revision=getattr(args, "expect_revision", None),
                             with_dependents=bool(getattr(args, "with_dependents", False)),
                             request_id=getattr(args, "request_id", None), dry_run=dry)
        elif action == "resume":
            res = co.resume(args.resume, reason=reason or "resume", request_id=getattr(args, "request_id", None), dry_run=dry)
        elif action == "undo_last":
            res = co.undo_last(reason=reason or "undo", request_id=getattr(args, "request_id", None), dry_run=dry)
        else:
            res = co.deploy(host.ROOT, reason=reason or "deploy", files=getattr(args, "files", None),
                            request_id=getattr(args, "request_id", None),
                            expect_revision=getattr(args, "expect_revision", None), dry_run=dry,
                            depends=tuple(getattr(args, "depends", None) or ()), adopt=bool(getattr(args, "adopt", False)),
                            accept_drift=tuple(getattr(args, "accept_drift", None) or ()))
    except Hot3Error as exc:
        res = exc.as_result(timings=co.timings)
    except FileLockBusy:
        res = result("PENDING_TX", "另一个部署正占着部署锁（等了 30 秒），这次没有写入任何文件")
    except (OSError, ValueError) as exc:
        res = result("ABORTED", "协议执行失败：%s" % exc, timings=co.timings)
    code = {"ok": 0, "pending": 3}.get(res["kind"], 1)
    files = []
    comp = res.get("composition") or {}
    subject_files = set((res.get("recovery") or {}).get("willWrite") and [r["name"] for r in res["recovery"]["willWrite"]] or [])
    tx = res.get("tx") or {}
    for w in tx.get("writes") or []:
        files.append({"name": w["name"], "action": "deploy", "state": w["state"], "origin": "hot3", "group": None,
                      "before": w.get("pre"), "after": w.get("post")})
    for name in sorted(subject_files - {f["name"] for f in files}):
        files.append({"name": name, "action": "deploy", "origin": "hot3"})
    for name in res.get("cold") or []:
        row = next((r for r in files if r["name"] == name), None)
        files.append({"name": name, "action": "cold" if name in host.COLD_FILES else "synced"})
    domains = [r for r in ((res.get("evidence") or {}).get("domains") or {}).values() if isinstance(r, dict)]
    failed = [f["name"] for f in files if f.get("state") not in (None, "ok")]
    blocked = [c.get("file") or c.get("unit") or "?" for c in (res.get("detail") or {}).get("conflicts", [])] \
        + [d["name"] for d in (res.get("detail") or {}).get("drift", [])]
    report = dict(res)
    report.update({"schema_version": "deploy-hot-report/1", "tool": "deploy_hot", "protocol": "hot3", "dry_run": dry,
                   "audit": False, "files": files, "domains": domains, "failed": failed, "blocked": blocked,
                   "closure_missing": [], "exit_code": code})
    report["result"] = res["outcome"]
    return code, report


def _watch_cli(co, host, args):
    """--watch 的进程级外壳：装 SIGINT／SIGTERM 处理器（置停位、不打断在途的一批），结束后把各批汇总成一份报告。
    退出码取最后一批的（0 已生效／3 待验证／1 阻断或失败）；一批都没发过按 0。"""
    import signal
    stop = {"flag": False, "signal": None}

    def _stop(signum, _frame):
        if stop["flag"]:
            raise KeyboardInterrupt   # 第二次 Ctrl-C：真的中断
        stop["flag"], stop["signal"] = True, signum
        co.log("收到停止信号：在途的一批做完就退出（再按一次立即中断）")

    previous = {}
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            previous[sig] = signal.signal(sig, _stop)
        except (ValueError, OSError, AttributeError):
            pass   # 不在主线程／平台不支持：照常跑，靠 stop 钩子或异常退出
    lines = []
    prune = getattr(args, "hot3_prune", None)

    def on_batch(res):
        if prune is not None and res.get("tx") and res.get("kind") in ("ok", "pending"):
            try:   # 显式带了 --prune-backups：每批落盘后按既有保留规则收 .pre-* 备份（否则长会话只增不减）
                prune()
            except OSError:
                pass
        lines.append({"batch": res["watch"]["batch"], "outcome": res["outcome"], "kind": res["kind"],
                      "tx": (res.get("tx") or {}).get("txId"), "message": res["message"], "at": res["watch"]["at"],
                      "generation": (res.get("base") or {}).get("generation")})

    interval = getattr(args, "watch_interval", None)
    quiet = getattr(args, "watch_quiet", None)
    try:
        batches = co.watch(host.ROOT, files=getattr(args, "files", None), reason=getattr(args, "reason", None) or "watch",
                           interval=WATCH_INTERVAL_S if interval is None else float(interval),
                           quiet=WATCH_QUIET_S if quiet is None else float(quiet),
                           stop=lambda: stop["flag"], on_batch=on_batch)
    finally:
        for sig, handler in previous.items():
            try:
                signal.signal(sig, handler)
            except (ValueError, OSError):
                pass
    last = batches[-1] if batches else result("NO_CHANGE", "watch 已关停：没有发布过任何批次")
    report = dict(last)
    report["recovery"] = {"watch": {"batches": lines, "count": len(lines), "stopped": True, "signal": stop["signal"],
                                    "at": time.time(), "generation": (last.get("base") or {}).get("generation")}}
    return {"ok": 0, "pending": 3}.get(last["kind"], 1), report


def _short(sha):
    return (sha or "-")[:8]


def format_report(report):
    """人读的输出行：结局、基线、任务、事务、逐文件前后摘要、回执、冲突、建议、耗时。机器可读走 --report-json。"""
    lines = ["[hot3] 结局  %s — %s" % (report.get("outcome"), report.get("message"))]
    base = report.get("base")
    if base:
        lines.append("基线    代次 %d · 向量 %s · 内容 %s · 基线 %s" % (base["generation"], _short(base["vectorDigest"]),
                                                                 _short(base["contentDigest"]), _short(base.get("baseline"))))
    task = report.get("task")
    if task:
        lines.append("任务    %s %s（%s）· 状态 %s · 活动 %s · 上一个 %s" % (task.get("short"), task.get("label"), task.get("branch"),
                                                                   task.get("state"), task.get("rev"), task.get("previous")))
    if report.get("revision"):
        lines.append("修订    %s" % report["revision"])
    tx = report.get("tx")
    if tx:
        lines.append("事务    %s · %s · 写入 %d · 清单 %d%s" % (tx["txId"], " → ".join(tx["phases"]), len(tx["writes"]),
                                                           len(tx.get("ready") or []), " · 等效（不重载）" if tx.get("equivalent") else ""))
        for w in tx["writes"]:
            lines.append("  %s  %s  %s → %s%s" % ("已部署" if w["state"] == "ok" else "失败  ", w["name"], _short(w.get("pre")),
                                             _short(w.get("post")), "" if w["state"] == "ok" else "（" + str(w.get("detail"))[:80] + "）"))
        for row in tx.get("ready") or []:
            lines.append("  清单    %s：%s%s" % (row.get("group"), row.get("result"),
                                             "" if row.get("transactionId") else "（" + str(row.get("reason")) + "）"))
        comp = tx.get("compensation")
        if comp:
            lines.append("  补偿    还原 %s · 对不上 %s" % (comp.get("restored"), comp.get("problems")))
    evidence = report.get("evidence")
    if evidence:
        for group, row in sorted((evidence.get("domains") or {}).items()):
            if row.get("transaction_id"):
                receipt = row.get("receipt") or {}
                lines.append("证据    域 %s：%s（第 %s 代，同 PID %s→%s，%sms%s%s）" % (
                    group, row.get("result"), receipt.get("generation") or row.get("active_generation_after"),
                    (row.get("pid_after") or (row.get("identity") or {}).get("pid") or (evidence.get("_pid"))), row.get("pid_after"),
                    row.get("ready_to_active_ms"), "，回执 epoch %s" % receipt["epoch"] if receipt.get("epoch") else "", _latency_note(row)))
            else:
                lines.append("证据    域 %s：%s（%s）" % (group, row.get("result"), row.get("reason")))
        for key, label in (("renderer", "渲染端"), ("python", "常驻 Python"), ("mainModules", "热主模块")):
            row = evidence.get(key)
            if row:
                lines.append("证据    %s：%s — %s%s" % (label, row.get("state"), row.get("detail"), _latency_note(row)))
    for c in (report.get("conflicts") or []) or ((report.get("detail") or {}).get("conflicts") or []):
        lines.append("冲突    %s %s%s：%s（归属 %s ↔ %s）" % (c.get("kind"), c.get("file"), "/" + str(c.get("unit")) if c.get("unit") and c.get("unit") != c.get("file") else "",
                                                       c.get("detail"), c.get("ours"), c.get("theirs")))
    for d in (report.get("detail") or {}).get("drift", []) or ((report.get("recovery") or {}).get("drift") or []) if isinstance(report.get("recovery"), dict) else []:
        lines.append("漂移    %s：活动组合 %s，磁盘 %s" % (d.get("name"), _short(d.get("expected") if isinstance(d.get("expected"), str) else (d.get("expected") or [""])[0]), _short(d.get("actual"))))
    if report.get("replayed"):
        request = report.get("request") or {}
        lines.append("幂等    这是 --request-id %s 的重复提交：返回原始结果（事务 %s），没有重复写入%s%s" % (
            request.get("requestId"), request.get("txId"),
            "；仍在生效" if request.get("stillActive") else "；已有后来的事务，原结果不再是在用的那一版" if request.get("superseded") else "",
            "（结果按事务日志重建）" if request.get("rebuilt") else ""))
    elif report.get("request"):
        lines.append("幂等    --request-id %s 已记入请求表（事务 %s）" % (report["request"].get("requestId"), report["request"].get("txId")))
    if report.get("advice"):
        lines.append("建议    " + report["advice"])
    timings = report.get("timings") or {}
    if timings:
        lines.append("耗时    " + " · ".join("%s %dms" % (k[:-3], v) for k, v in timings.items()))
    recovery = report.get("recovery")
    if isinstance(recovery, dict) and not tx and report.get("outcome") in ("NO_CHANGE", "PASS", "UNVERIFIED", "EXTERNAL_WRITE",
                                                                          "CORRUPT", "RECOVERY_REQUIRED", "ACTIVE"):
        lines.append("明细    " + json.dumps(recovery, ensure_ascii=False, sort_keys=True)[:2400])
    return lines
