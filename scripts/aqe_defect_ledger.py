#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""aqe_defect_ledger.py — AQE 2.0 缺陷账本（spec 05「Defect Loop」）。

状态机（实现者自报与独立验收严格分开）：
    OPEN ──fix──► FIXED ──verify──► VERIFIED
      │               │
      └──block──► BLOCKED ◄──block──┘

硬约束（CLI 强制，不是纪律呼吁）：
- verify 必须给出独立验收人（--by），且不得与登记人/修复人相同——实现者不能自签关闭（QA-07/RED-04）。
- verify 必须引用证据（--evidence 路径；存在性检查）。
- 同一缺陷的修复尝试（--fix）默认上限 3 次（policy 提案值），根因相同且无新证据的第 4 次直接拒绝。
- BLOCKED 必须带原因；账本 JSON 原子写，损坏即拒绝（不静默重建）。

用法：
  python3 -B scripts/aqe_defect_ledger.py --ledger <json> add --id AQE-D1 --severity P2 --scenario ... --by <人>
                                           [--contract-id REQ-x] [--domain settings]
  python3 -B scripts/aqe_defect_ledger.py --ledger <json> fix  --id AQE-D1 --commit <sha> --regression <test> --by <人>
  python3 -B scripts/aqe_defect_ledger.py --ledger <json> verify --id AQE-D1 --by <独立验收人> --evidence <路径>
  python3 -B scripts/aqe_defect_ledger.py --ledger <json> block --id AQE-D1 --reason ... --by <人>
  python3 -B scripts/aqe_defect_ledger.py --ledger <json> list [--status OPEN]
  python3 -B scripts/aqe_defect_ledger.py --ledger <json> gate-check [--allow-p3-deferred]
  python3 -B scripts/aqe_defect_ledger.py --ledger <json> reverify-plan --fixed-domain <域> --all-domains <d1,d2>

gate-check（QA-07：不许带病宣布 COMPLETE）退出码：
  0 GATE_OK      全部缺陷已由独立 QA VERIFIED 且账本完整性/独立性核对通过
  1 GATE_BLOCKED 存在 OPEN / FIXED（自报修复未复验）/ BLOCKED 缺陷（--allow-p3-deferred 可授权 P3 延期）
  2 INTEGRITY_VIOLATION  VERIFIED 记录缺 verified_by/verify_evidence，或验收人=登记人/修复人（账本被篡改）
"""
import argparse
import json
import os
import sys
import time
from pathlib import Path

LEDGER_SCHEMA = "raxbox.aqe.defect-ledger/1"
MAX_REPAIRS = 3
TERMINAL = ("VERIFIED", "BLOCKED")


class LedgerError(SystemExit):
    pass


def load(path, must_exist=False):
    p = Path(path)
    if must_exist and not p.exists():
        raise LedgerError(f"[账本] 账本文件不存在（{p}）：gate-check/reverify-plan 拒绝缺失账本放行（fail-closed）")
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"schema": LEDGER_SCHEMA, "defects": []}
    except ValueError as exc:
        raise LedgerError(f"[账本] 账本文件损坏（{exc}）：拒绝操作，不静默重建") from None
    if not isinstance(data, dict) or data.get("schema") != LEDGER_SCHEMA or not isinstance(data.get("defects"), list):
        raise LedgerError("[账本] schema 不认：拒绝操作")
    return data


def save(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + f".tmp{os.getpid()}")
    tmp.write_bytes(json.dumps(data, ensure_ascii=False, indent=1, sort_keys=True).encode("utf-8"))
    os.replace(tmp, path)


def find(data, defect_id):
    for item in data["defects"]:
        if item.get("id") == defect_id:
            return item
    raise LedgerError(f"[账本] 缺陷不存在：{defect_id}")


def _require(value, name):
    if not value:
        raise LedgerError(f"[账本] --{name} 必填（账本不留含糊记录）")
    return value


def gate_check(data, allow_p3_deferred=False):
    """QA-07：不许带病宣布 COMPLETE。完整性/独立性（exit 2）优先于阻塞（exit 1）。"""
    blocking, integrity, deferred = [], [], []
    for item in data["defects"]:
        if not isinstance(item, dict):
            integrity.append(({"id": "<non-dict>"}, "缺陷条目不是对象：账本损坏"))
            continue
        status, severity = item.get("status"), item.get("severity")
        if status in ("OPEN", "FIXED", "BLOCKED"):
            if allow_p3_deferred and severity == "P3" and status != "FIXED":
                deferred.append(item)
            else:
                blocking.append(item)
        elif status == "VERIFIED":
            who, evidence = item.get("verified_by"), item.get("verify_evidence")
            if not who or not evidence:
                integrity.append((item, "VERIFIED 缺 verified_by/verify_evidence：账本被篡改或绕过 verify 手写（QA-07）"))
            elif who in (item.get("reported_by"), item.get("fixer")):
                integrity.append((item, f"verified_by={who} 与登记人/修复人相同：自签复验（QA-07/RED-04）"))
        else:
            integrity.append((item, f"未知或缺失状态 status={status!r}：账本损坏或篡改（fail-closed）"))
    for item, why in integrity:
        print(f"[GATE] INTEGRITY_VIOLATION {item['id']}: {why}")
    if integrity:
        print(f"[GATE] INTEGRITY_VIOLATION：{len(integrity)} 条 VERIFIED 记录未通过独立性与完整性核对")
        return 2
    for item in blocking:
        if item["status"] == "OPEN":
            why = "OPEN：未经独立 QA 复验关闭"
        elif item["status"] == "FIXED":
            why = "FIXED：实现者自报修复未复验，不算通过（QA-07）"
        else:
            why = f"BLOCKED：{item.get('blocked_reason') or '（无原因记录）'}"
        print(f"[GATE] BLOCK {item['id']} [{item.get('severity')}] {item['status']}: {why}")
    for item in deferred:
        print(f"[GATE] P3_DEFERRED {item['id']}: 用户授权延期（--allow-p3-deferred，spec 05「任何延期必须明确授权」）")
    if blocking:
        print(f"[GATE] GATE_BLOCKED：{len(blocking)} 条缺陷阻塞 COMPLETE")
        return 1
    print("[GATE] GATE_OK：无未复验/阻塞缺陷，账本完整性与独立验收全部通过")
    return 0


def reverify_plan(data, fixed_domain, all_domains):
    """QA-06：修复某域缺陷后，只复验失效证据（修复域 + 仍有未关闭缺陷的域），保留其余域的有效证据。"""
    if not fixed_domain:
        raise LedgerError("[复验计划] --fixed-domain 必填")
    if not all_domains:
        raise LedgerError("[复验计划] --all-domains 必填（逗号分隔的域名列表）")
    domains = [d.strip() for d in all_domains.split(",") if d.strip()]
    if fixed_domain not in domains:
        raise LedgerError(f"[复验计划] fixed-domain（{fixed_domain}）不在 --all-domains（{all_domains}）里")
    non_terminal = {"OPEN", "FIXED", "BLOCKED"}
    dirty, unscoped = {}, []
    for item in data["defects"]:
        if not isinstance(item, dict):
            continue   # 非 dict 行由 gate_check 报 INTEGRITY_VIOLATION；复验计划只求不裸栈
        domain = item.get("domain") or ""
        if item.get("status") in non_terminal:
            if domain in domains:
                dirty.setdefault(domain, []).append(item["id"])
            else:
                unscoped.append(f"{item['id']}@{domain or '(无域)'}")
    reverify = [fixed_domain] + [d for d in domains if d != fixed_domain and d in dirty]
    preserved = [d for d in domains if d not in reverify]
    reasons = {fixed_domain: "修复所在域：fix 使该域证据失效，必须重新复验"}
    for d in reverify[1:]:
        reasons[d] = f"该域存在未关闭缺陷（{','.join(dirty[d])}）：其证据不能当作已验状态"
    plan = {"schema": "raxbox.aqe.reverify-plan/1", "fixed_domain": fixed_domain,
            "reverify": reverify, "preserved": preserved, "reasons": reasons, "unscoped_open": unscoped}
    print(json.dumps(plan, ensure_ascii=False, indent=1, sort_keys=True))
    print(f"[复验计划] 需复验 {len(reverify)} 域（{','.join(reverify)}）；证据保留 {len(preserved)} 域（{','.join(preserved) or '-'}）")
    return 0


def main(argv=None):
    try:
        return _main(argv)
    except LedgerError as exc:
        print(exc, file=sys.stderr)
        return 2


def _main(argv=None):
    ap = argparse.ArgumentParser(description="AQE defect ledger (OPEN/FIXED/VERIFIED/BLOCKED, no self-verification)")
    ap.add_argument("--ledger", required=True)
    # 域参数同时挂在主解析器与 reverify-plan 子解析器（子命令前置写法也收）；
    # 子解析器 default=SUPPRESS 保证「前置给值」不被覆盖。
    ap.add_argument("--fixed-domain", dest="fixed_domain", default=None)
    ap.add_argument("--all-domains", dest="all_domains", default=None)
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_add = sub.add_parser("add")
    p_add.add_argument("--id", required=True)
    p_add.add_argument("--severity", required=True, choices=["P0", "P1", "P2", "P3"])
    p_add.add_argument("--scenario", required=True, dest="scenario")
    p_add.add_argument("--expected", required=True)
    p_add.add_argument("--actual", required=True)
    p_add.add_argument("--repro", required=True, dest="repro")
    p_add.add_argument("--candidate", default="")
    p_add.add_argument("--evidence", default="")
    p_add.add_argument("--contract-id", default="", dest="contract_id", help="合同/需求 ID（可留空）")
    p_add.add_argument("--domain", default="", help="责任域（供 reverify-plan 域scoped 复验）")
    p_add.add_argument("--by", required=True)

    p_fix = sub.add_parser("fix")
    p_fix.add_argument("--id", required=True)
    p_fix.add_argument("--commit", required=True)
    p_fix.add_argument("--regression", default="", help="回归测试（锁住该缺陷的用例）")
    p_fix.add_argument("--root-cause", default="", dest="root_cause")
    p_fix.add_argument("--evidence", default="")
    p_fix.add_argument("--by", required=True)

    p_ver = sub.add_parser("verify")
    p_ver.add_argument("--id", required=True)
    p_ver.add_argument("--by", required=True, help="独立验收人（不得与登记人/修复人相同）")
    p_ver.add_argument("--evidence", required=True, help="复验证据路径（必须存在）")

    p_blk = sub.add_parser("block")
    p_blk.add_argument("--id", required=True)
    p_blk.add_argument("--reason", required=True)
    p_blk.add_argument("--by", required=True)

    p_lst = sub.add_parser("list")
    p_lst.add_argument("--status", default=None)

    p_gate = sub.add_parser("gate-check", help="QA-07：全部缺陷已独立 VERIFIED 且账本完整才允许 COMPLETE")
    p_gate.add_argument("--allow-p3-deferred", action="store_true", dest="allow_p3_deferred",
                        help="用户明确授权 P3 延期：OPEN/BLOCKED 的 P3 不阻塞（FIXED 仍须复验）")

    p_rv = sub.add_parser("reverify-plan", help="QA-06：修复某域后计算需复验与可保留证据的域")
    p_rv.add_argument("--fixed-domain", dest="fixed_domain", default=argparse.SUPPRESS)
    p_rv.add_argument("--all-domains", dest="all_domains", default=argparse.SUPPRESS)

    args = ap.parse_args(argv)
    data = load(args.ledger, must_exist=(args.cmd in ("gate-check", "reverify-plan")))
    if args.cmd == "add":
        if any(item.get("id") == args.id for item in data["defects"]):
            raise LedgerError(f"[账本] 缺陷 ID 重复：{args.id}")
        data["defects"].append({
            "id": args.id, "severity": args.severity, "scenario": args.scenario,
            "expected": args.expected, "actual": args.actual, "repro": args.repro,
            "candidate": args.candidate, "evidence": args.evidence,
            "contract_id": args.contract_id, "domain": args.domain,
            "status": "OPEN", "reported_by": args.by, "repairs": [], "fix_commit": None,
            "regression": None, "verified_by": None, "verify_evidence": None,
            "blocked_reason": None, "opened_at": time.time(), "updated_at": time.time()})
    elif args.cmd == "fix":
        item = find(data, args.id)
        if item["status"] in TERMINAL:
            raise LedgerError(f"[账本] {args.id} 已是终态 {item['status']}：新问题请另立新 ID")
        repairs = item.get("repairs") or []
        if len(repairs) >= MAX_REPAIRS:
            raise LedgerError(f"[账本] {args.id} 已有 {len(repairs)} 次修复尝试（上限 {MAX_REPAIRS}）："
                              "根因无新证据不许继续试错，转 BLOCKED 或重审根因（spec 05）")
        if repairs and args.root_cause and repairs[-1].get("root_cause") == args.root_cause and not args.evidence:
            raise LedgerError("[账本] 与上次相同的根因且无新证据：不许再记一次修复尝试")
        repairs.append({"commit": args.commit, "regression": args.regression, "root_cause": args.root_cause,
                        "evidence": args.evidence, "by": args.by, "at": time.time()})
        item.update(status="FIXED", fix_commit=args.commit, regression=args.regression or item.get("regression"),
                    repairs=repairs, fixer=args.by, updated_at=time.time())
    elif args.cmd == "verify":
        item = find(data, args.id)
        if item["status"] != "FIXED":
            raise LedgerError(f"[账本] {args.id} 状态是 {item['status']}：只有 FIXED 可复验")
        who = _require(args.by, "by")
        if who in (item.get("reported_by"), item.get("fixer")):
            raise LedgerError(f"[账本] {args.id} 的验收人（{who}）与登记人/修复人相同：独立验收缺位，不得关闭（QA-07）")
        if not Path(args.evidence).exists():
            raise LedgerError(f"[账本] 复验证据不存在：{args.evidence}")
        item.update(status="VERIFIED", verified_by=who, verify_evidence=args.evidence, updated_at=time.time())
    elif args.cmd == "block":
        item = find(data, args.id)
        _require(args.reason, "reason")
        # 独立性（对抗审查 2026-12-08）：FIXED→BLOCKED 实质是「推翻修复」，不得由修复人自己操作——
        # 那等于实现者绕过独立验收关闭缺陷（QA-07）。OPEN→BLOCKED（申报被阻塞）不受此限。
        if item["status"] == "FIXED" and args.by == item.get("fixer"):
            raise LedgerError(f"[账本] {args.id} 处于 FIXED：修复人不得自行把它转 BLOCKED 绕过复验，"
                              "由独立验收人判定（verify 通过/失败或他人 block）")
        item.update(status="BLOCKED", blocked_reason=args.reason, blocked_by=args.by, updated_at=time.time())
    elif args.cmd == "list":
        rows = [item for item in data["defects"] if args.status is None or item["status"] == args.status]
        for item in rows:
            print(f"{item['id']} [{item['severity']}] {item['status']:8} {item['scenario'][:40]} "
                  f"fix={item.get('fix_commit') or '-'} verify={item.get('verified_by') or '-'}")
        print(f"共 {len(rows)} 条（账本 {len(data['defects'])} 条）")
        save(args.ledger, data)
        return 0
    elif args.cmd == "gate-check":
        return gate_check(data, allow_p3_deferred=bool(getattr(args, "allow_p3_deferred", False)))
    elif args.cmd == "reverify-plan":
        return reverify_plan(data, getattr(args, "fixed_domain", None), getattr(args, "all_domains", None))
    save(args.ledger, data)
    item = data["defects"][-1] if args.cmd == "add" else find(data, args.id)
    print(f"[账本] {item['id']} → {item['status']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
