# -*- coding: utf-8 -*-
"""远端查询回归：所有客户端状态、数据库和通道均隔离，不连接网络。"""
import importlib.util
import io
import json
import os
from pathlib import Path
import shlex
import sqlite3
import subprocess
import tempfile
import threading
import time
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("zusage_remote_test", ROOT / "zusage.py")
zusage = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(zusage)


# 进程内 serve 会按 TTL 拉新价表（真实联网，还会把 pricing-cache.json 写进检出目录）：回归不出网。
_NO_PRICING_REFRESH = None


def setUpModule():
    global _NO_PRICING_REFRESH
    if zusage._pricing is None:
        return   # 按脚本直跑时 zusage 导不到 token_pricing，serve 本就不刷新价表
    _NO_PRICING_REFRESH = mock.patch.object(zusage._pricing, "start_refresh", return_value=None)
    _NO_PRICING_REFRESH.start()


def tearDownModule():
    global _NO_PRICING_REFRESH
    if _NO_PRICING_REFRESH is not None:
        _NO_PRICING_REFRESH.stop()
        _NO_PRICING_REFRESH = None

A = "remote:ssh:a:22:u:/p"
B = "remote:ssh:b:22:u:/p"
W = "remote:wsl:Ubuntu:dev:/p"
SRV = "remote:server:srv1:/p"


def entry(host, path="/p"):
    return {"kind": "remote", "workspacePath": path,
            "target": {"kind": "ssh", "host": host, "username": "u"}}


def wsl_entry(distro="Ubuntu", user="dev", path="/p", identity=None):
    e = {"kind": "remote", "workspacePath": path,
         "target": {"kind": "wsl", "distro": distro}}
    if user is not None:
        e["target"]["user"] = user
    if identity is not None:
        e["workspaceIdentity"] = identity
    return e


def docker_entry(container="box", path="/p", identity=None):
    e = {"kind": "remote", "workspacePath": path,
         "target": {"kind": "docker", "container": container}}
    if identity is not None:
        e["workspaceIdentity"] = identity
    return e


def write_setting(root, payload):
    path = Path(root) / ".zcode" / "v2" / "setting.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload), encoding="utf-8")
    zusage._CLIENT_STATE_CACHE["sig"] = None
    zusage._CLIENT_STATE_CACHE["server_sig"] = None
    return path


class IsolatedTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        patches = [mock.patch.dict(os.environ, {"ZCODE_DESKTOP_HOME_DIR": self.tmp.name,
                                               "ZUSAGE_REMOTE_CHILD": "0"}),
                   mock.patch.object(subprocess, "Popen", side_effect=AssertionError("network/process forbidden")),
                   mock.patch.object(zusage, "_load_lang", return_value="zh")]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)
        zusage._CLIENT_STATE_CACHE.update(sig=None, entries=[], server_sig=None, server_hist=[])
        zusage._REMOTE_NEG.clear()
        zusage._AGG_CACHE.clear()
        self.addCleanup(zusage._REMOTE_NEG.clear)
        self.addCleanup(zusage._AGG_CACHE.clear)

    def setup_targets(self):
        return zusage._remote_setup({"remote": {"auto": False, "enabled": True, "targets": [
            {"ssh": ["ssh", "u@a"], "identity": A},
            {"ssh": ["ssh", "u@b"], "identity": B}]}})


class DiscoveryTests(IsolatedTests):
    def test_real_dot_zcode_path_and_home_trim(self):
        write_setting(self.tmp.name, {"lastWorkspaceSession": [entry("A")]})
        with mock.patch.dict(os.environ, {"ZCODE_DESKTOP_HOME_DIR": " " + self.tmp.name + " "}):
            self.assertEqual(zusage._desktop_setting_path(), Path(self.tmp.name) / ".zcode/v2/setting.json")
            self.assertEqual(zusage._auto_targets({})[0]["identities"], [A])

    def test_legacy_history_and_reference(self):
        legacy = dict(entry("a"), id="old")
        for payload in ({"remoteWorkspaceHistory": [legacy]},
                        {"lastWorkspaceSession": [{"kind": "remote", "historyId": "old"}],
                         "remoteWorkspaceHistory": [legacy]}):
            write_setting(self.tmp.name, payload)
            self.assertEqual(zusage._auto_targets({})[0]["identities"], [A])

    def test_password_entry_still_gets_batchmode_channel(self):
        # 宿主保存了密码（passwordCredentialKey）不代表只能密码登录：仍生成 BatchMode 通道，
        # 本机 SSH key/agent 可用时就能免交互连上；只支持密码时 ssh 快速失败（不会卡在认证提示）。
        pwd = entry("password")
        pwd["target"]["passwordCredentialKey"] = "secret-ref"
        write_setting(self.tmp.name, {"lastWorkspaceSession": [entry("A"), entry("a", "/other"), pwd]})
        rows = zusage._auto_targets({})
        self.assertEqual(len(rows), 2)
        by_argv = {tuple(r["ssh_argv"]): r["identities"] for r in rows}
        self.assertEqual(by_argv[("ssh", "-o", "BatchMode=yes", "u@A")],
                         [A, "remote:ssh:a:22:u:/other"])
        self.assertEqual(by_argv[("ssh", "-o", "BatchMode=yes", "u@password")],
                         ["remote:ssh:password:22:u:/p"])

    def test_password_ssh_entry_routes_server_identity(self):
        # 4.2.x 的 Source Server 连接把传输级条目写成 passwordCredentialKey，
        # 会话 scope 使用 sourceServerWorkspaceHistory 的 remote:server: 身份：
        # 仍须按归一路径并进同一条 BatchMode ssh 通道，否则报 "remote target not configured"。
        pwd = entry("gpu.example.com", "/srv/proj")
        pwd["target"].update(port=22, username="kali", passwordCredentialKey="secret-ref")
        srv = "remote:server:srv1:/srv/proj"
        write_setting(self.tmp.name, {
            "lastWorkspaceSession": [pwd],
            "sourceServerWorkspaceHistory": [
                {"workspacePath": "/srv/proj", "workspaceIdentity": srv,
                 "sourceServerId": "srv1"}]})
        rows = zusage._auto_targets({})
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["ssh_argv"],
                         ["ssh", "-o", "BatchMode=yes", "kali@gpu.example.com"])
        self.assertEqual(rows[0]["identities"],
                         ["remote:ssh:gpu.example.com:22:kali:/srv/proj", srv])
        setup = zusage._remote_setup({})
        self.assertEqual(setup["identities"][srv], setup["identities"][rows[0]["identities"][0]])

    def test_password_channel_does_not_displace_other_channels_server_identity(self):
        # 仅密码条目参与自动目标之前是整条跳过的：同一路径另有别名/显式密钥/WSL 条目时，
        # server 身份一直归那条通道。仅密码通道只是归属的后备，不得把这条路径挤成
        # 「多条通道命中」的歧义——否则原本可路由的连接会退回 "remote target not configured"。
        # 「仅密码」＝没有别名也没有私钥：别名 + 密码、私钥 + 密码并存的条目照常认领。
        srv = "remote:server:srv1:/srv/proj"
        pwd_argv = ("ssh", "-o", "BatchMode=yes", "u@gpu.example.com")
        other_argv = ("ssh", "-o", "BatchMode=yes", "u@backup.example.com")
        alias_argv = ("ssh", "-o", "BatchMode=yes", "gpu")
        key_argv = ("ssh", "-o", "BatchMode=yes", "-i", "/key", "-o", "IdentitiesOnly=yes",
                    "u@gpu.example.com")
        wsl_argv = ("wsl.exe", "-d", "Ubuntu", "-u", "dev", "--exec")

        def ssh_entry(host="gpu.example.com", **target):
            e = entry(host, "/srv/proj")
            e["target"].update(target)
            return e

        pwd = ssh_entry(passwordCredentialKey="secret-ref")
        pwd_other = ssh_entry("backup.example.com", passwordCredentialKey="secret-ref")
        cases = [
            ([ssh_entry(sshConfigAlias="gpu", privateKeyPath="/key"), pwd], alias_argv, pwd_argv),
            ([pwd, ssh_entry(sshConfigAlias="gpu", privateKeyPath="/key")], alias_argv, pwd_argv),   # 与条目顺序无关
            ([ssh_entry(privateKeyPath="/key"), pwd], key_argv, pwd_argv),
            ([wsl_entry("Ubuntu", "dev", "/srv/proj"), pwd], wsl_argv, pwd_argv),
            ([ssh_entry(sshConfigAlias="gpu", passwordCredentialKey="secret-ref"), pwd_other],
             alias_argv, other_argv),
            ([ssh_entry(privateKeyPath="/key", passwordCredentialKey="secret-ref"), pwd_other],
             key_argv, other_argv),
        ]
        for entries, argv, fallback_argv in cases:
            with self.subTest(targets=[sorted(e["target"]) for e in entries]):
                write_setting(self.tmp.name, {
                    "lastWorkspaceSession": entries,
                    "sourceServerWorkspaceHistory": [
                        {"workspacePath": "/srv/proj", "workspaceIdentity": srv,
                         "sourceServerId": "srv1"}]})
                rows = zusage._auto_targets({})
                by_argv = {tuple(r["ssh_argv"]): r["identities"] for r in rows}
                self.assertEqual(len(rows), 2, "仅密码条目保留自己的通道，不与凭据通道合并")
                self.assertIn(fallback_argv, by_argv)
                self.assertIn(srv, by_argv[argv], "server 身份仍归原有的那条通道")
                self.assertNotIn(srv, by_argv[fallback_argv], "仅密码通道不抢 server 身份")
                setup = zusage._remote_setup({})
                self.assertEqual(setup["targets"][setup["identities"][srv]]["ssh_argv"], list(argv))

    def test_duplicate_entries_do_not_duplicate_identities(self):
        # 同一连接、同一路径的重复条目（客户端历史里常见）：并成一条通道，身份不重复登记。
        pwd = entry("gpu.example.com", "/srv/proj")
        pwd["target"]["passwordCredentialKey"] = "secret-ref"
        write_setting(self.tmp.name, {"lastWorkspaceSession": [pwd, dict(pwd)]})
        rows = zusage._auto_targets({})
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["identities"], ["remote:ssh:gpu.example.com:22:u:/srv/proj"])

    def test_two_password_channels_on_one_path_stay_ambiguous(self):
        # 同一路径只有仅密码条目、却来自两台主机：与其它通道一样无法唯一归属，不并（fail-closed）。
        a, b = entry("a.example.com", "/srv/proj"), entry("b.example.com", "/srv/proj")
        a["target"]["passwordCredentialKey"] = b["target"]["passwordCredentialKey"] = "secret-ref"
        srv = "remote:server:srv1:/srv/proj"
        write_setting(self.tmp.name, {
            "lastWorkspaceSession": [a, b],
            "sourceServerWorkspaceHistory": [
                {"workspacePath": "/srv/proj", "workspaceIdentity": srv, "sourceServerId": "srv1"}]})
        rows = zusage._auto_targets({})
        self.assertEqual(len(rows), 2)
        for r in rows:
            self.assertNotIn(srv, r["identities"])
        self.assertNotIn(srv, zusage._remote_setup({})["identities"])

    def test_password_entry_keeps_non_default_port(self):
        # 端口≠22 的仅密码条目：-p 与身份里的端口都要跟上（身份是路由键，错一个字符就路由不到）。
        pwd = entry("gpu.example.com")
        pwd["target"].update(port=2222, passwordCredentialKey="secret-ref")
        write_setting(self.tmp.name, {"lastWorkspaceSession": [pwd]})
        rows = zusage._auto_targets({})
        self.assertEqual(rows[0]["ssh_argv"],
                         ["ssh", "-o", "BatchMode=yes", "-p", "2222", "u@gpu.example.com"])
        self.assertEqual(rows[0]["identities"], ["remote:ssh:gpu.example.com:2222:u:/p"])

    def test_password_entry_merges_with_credentialless_entry_on_same_connection(self):
        # 合并键只看连接（主机/端口/用户），不看凭据类型：同一连接的仅密码条目与无凭据
        # 条目 argv 相同，是同一条通道，两个工作区身份聚在一起。
        pwd = entry("gpu.example.com", "/one")
        pwd["target"]["passwordCredentialKey"] = "secret-ref"
        plain = entry("gpu.example.com", "/two")
        write_setting(self.tmp.name, {"lastWorkspaceSession": [pwd, plain]})
        rows = zusage._auto_targets({})
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["ssh_argv"], ["ssh", "-o", "BatchMode=yes", "u@gpu.example.com"])
        self.assertEqual(rows[0]["identities"],
                         ["remote:ssh:gpu.example.com:22:u:/one", "remote:ssh:gpu.example.com:22:u:/two"])

    def test_server_identity_not_duplicated_when_transport_entry_carries_it(self):
        # 传输条目自己就带着同一个 remote:server: 身份时，按路径并入 server 身份不得重复登记。
        srv = "remote:server:srv1:/srv/proj"
        pwd = entry("gpu.example.com", "/srv/proj")
        pwd["target"]["passwordCredentialKey"] = "secret-ref"
        pwd["workspaceIdentity"] = srv
        write_setting(self.tmp.name, {
            "lastWorkspaceSession": [pwd],
            "sourceServerWorkspaceHistory": [
                {"workspacePath": "/srv/proj", "workspaceIdentity": srv, "sourceServerId": "srv1"}]})
        rows = zusage._auto_targets({})
        self.assertEqual(rows[0]["identities"], [srv])

    def test_legacy_test_actually_uses_legacy_key(self):
        alias = entry("a")
        alias["target"].update(sshConfigAlias="alias", privateKeyPath="/key")
        write_setting(self.tmp.name, {"remoteWorkspaceHistory": [alias]})
        self.assertEqual(zusage._auto_targets({})[0]["ssh_argv"], ["ssh", "-o", "BatchMode=yes", "alias"])

    def test_bad_json_shape_and_deleted_setting(self):
        path = write_setting(self.tmp.name, [])
        self.assertEqual(zusage._auto_targets({}), [])
        write_setting(self.tmp.name, {"lastWorkspaceSession": [entry("a")]})
        self.assertEqual(len(zusage._auto_targets({})), 1)
        path.unlink()
        self.assertEqual(zusage._auto_targets({}), [])

    def test_wsl_auto_channel_user_and_exec(self):
        write_setting(self.tmp.name, {"lastWorkspaceSession": [wsl_entry()]})
        rows = zusage._auto_targets({})
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["ssh_argv"], ["wsl.exe", "-d", "Ubuntu", "-u", "dev", "--exec"])
        self.assertEqual(rows[0]["identities"], [W])
        self.assertEqual(rows[0]["host_label"], "wsl:Ubuntu")
        # wsl --exec 无登录 shell、CWD 不可靠：自动默认脚本带 ~ 前缀；显式 remote.script 优先。
        setup = zusage._remote_setup({})
        self.assertEqual(setup["targets"][setup["identities"][W]]["script"],
                         "~/.zcode/zcode-token-usage-statusbar/zusage.py")
        setup = zusage._remote_setup({"remote": {"script": "/opt/custom/zusage.py"}})
        self.assertEqual(setup["targets"][setup["identities"][W]]["script"], "/opt/custom/zusage.py")

    def test_wsl_identity_fallbacks_match_client_algorithm(self):
        # 条目缺 workspaceIdentity 时按客户端 buildRemoteWorkspaceIdentity 兜底；
        # 无 user 段走 legacy 两段格式；缺 distro 归一为 default；路径反斜杠归一。
        write_setting(self.tmp.name, {"lastWorkspaceSession": [
            wsl_entry(user=None),
            wsl_entry(distro="", user=None, path=r"\opt\w"),
            wsl_entry(distro="Debian", user=None)]})
        rows = zusage._auto_targets({})
        self.assertEqual([r["host_label"] for r in rows], ["wsl:Debian", "wsl:Ubuntu", "wsl:default"])
        self.assertEqual(rows[0]["ssh_argv"], ["wsl.exe", "-d", "Debian", "--exec"])
        # distro 缺省时客户端 buildWslArgs 不拼 -d（WSL 无 "default" 发行版，走默认发行版）；
        # 身份兜底仍按客户端 bss 用字面 "default"。
        self.assertEqual(rows[2]["ssh_argv"], ["wsl.exe", "--exec"])
        identities = sorted(r["identities"][0] for r in rows)
        self.assertEqual(identities,
                         ["remote:wsl:Debian:/p", "remote:wsl:Ubuntu:/p", "remote:wsl:default:/opt/w"])
        back = zusage._wsl_identity("Ubuntu", "", r"\opt\w")
        self.assertEqual(back, "remote:wsl:Ubuntu:/opt/w")

    def test_wsl_316_server_identity_routes_over_wsl_channel(self):
        # v3.16 客户端握手后把 WSL 会话身份升级为 remote:server:<id>:/p，
        # 持久化 target 仍是传输级 wsl：身份原样采用并路由到 wsl.exe 通道。
        write_setting(self.tmp.name, {"lastWorkspaceSession": [
            wsl_entry(identity=SRV), wsl_entry(path="/q", identity="remote:server:srv1:/q")]})
        rows = zusage._auto_targets({})
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["ssh_argv"], ["wsl.exe", "-d", "Ubuntu", "-u", "dev", "--exec"])
        self.assertEqual(rows[0]["identities"], [SRV, "remote:server:srv1:/q"])
        setup = zusage._remote_setup({})
        for ident in rows[0]["identities"]:
            self.assertEqual(setup["identities"][ident], setup["identities"][SRV])

    def test_wsl_same_distro_different_user_split(self):
        write_setting(self.tmp.name, {"lastWorkspaceSession": [
            wsl_entry(user="dev"), wsl_entry(user="root")]})
        rows = zusage._auto_targets({})
        self.assertEqual(len(rows), 2)
        self.assertEqual(sorted(r["ssh_argv"][-3:] for r in rows),
                         [["-u", "dev", "--exec"], ["-u", "root", "--exec"]])

    def test_docker_auto_channel_and_server_kind_skipped(self):
        write_setting(self.tmp.name, {"lastWorkspaceSession": [
            docker_entry(identity="remote:docker:box:/p"),
            {"kind": "remote", "workspacePath": "/p", "target": {"kind": "server", "url": "http://x"}},
            {"kind": "remote", "workspacePath": "/p", "target": {"kind": "docker"}},
            wsl_entry(distro="Debian", user=None, identity="remote:wsl:Debian:/p")]})
        rows = zusage._auto_targets({})
        self.assertEqual(len(rows), 2)
        by_label = {r["host_label"]: r for r in rows}
        self.assertEqual(by_label["docker:box"]["ssh_argv"], ["docker", "exec", "-i", "box"])
        self.assertEqual(by_label["docker:box"]["identities"], ["remote:docker:box:/p"])
        self.assertEqual(by_label["wsl:Debian"]["ssh_argv"], ["wsl.exe", "-d", "Debian", "--exec"])

    def test_316_server_history_identities_join_transport_by_path(self):
        # 3.16 客户端把握手升级后的 remote:server:<id>:/path 记在 sourceServerWorkspaceHistory，
        # lastWorkspaceSession 投影刻意剥掉 server 形态只留传输级 legacy 身份（客户端源码
        # workspace-settings.ts / remoteWorkspaceHistory.ts 实证）：插件按归一路径把 server
        # 身份并进同一条传输通道，路径归一与客户端 normalizeWorkspacePathForIdentity 同款。
        write_setting(self.tmp.name, {
            "lastWorkspaceSession": [wsl_entry(), wsl_entry(path="/q")],
            "sourceServerWorkspaceHistory": [
                {"workspacePath": "/p/", "workspaceIdentity": SRV, "sourceServerId": "srv1"},
                {"workspacePath": "/q", "workspaceIdentity": "remote:server:srv1:/q",
                 "sourceServerId": "srv1"}]})
        rows = zusage._auto_targets({})
        self.assertEqual(len(rows), 1)
        # 条目自身身份先收齐，server 身份统一在循环后并入（顺序对路由无影响）。
        self.assertEqual(rows[0]["identities"],
                         [W, "remote:wsl:Ubuntu:dev:/q", SRV, "remote:server:srv1:/q"])

    def test_server_history_failclosed_on_ambiguity(self):
        # 同一路径混入多个 sourceServerId 无法唯一归属服务器、非 remote:server: 前缀、
        # 路径命中多条通道：三种情况都不并，保持各自 fail-closed 行为。
        write_setting(self.tmp.name, {
            "lastWorkspaceSession": [wsl_entry(), wsl_entry(distro="Debian", user=None)],
            "sourceServerWorkspaceHistory": [
                {"workspacePath": "/p", "workspaceIdentity": "remote:server:srv1:/p",
                 "sourceServerId": "srv1"},
                {"workspacePath": "/p", "workspaceIdentity": "remote:server:srv2:/p",
                 "sourceServerId": "srv2"},
                {"workspacePath": "/q", "workspaceIdentity": "remote:wsl:Ubuntu:dev:/q",
                 "sourceServerId": "srv1"}]})
        rows = zusage._auto_targets({})
        by_label = {r["host_label"]: r for r in rows}
        self.assertEqual(by_label["wsl:Ubuntu"]["identities"], [W])
        self.assertEqual(by_label["wsl:Debian"]["identities"], ["remote:wsl:Debian:/p"])
        # 单 owner 但 /p 同时命中 Ubuntu 与 Debian 两条通道：归属歧义，两条都不并，
        # 不按 setting.json 条目顺序猜首条（顺序会随客户端最近使用排序漂移）。
        write_setting(self.tmp.name, {
            "lastWorkspaceSession": [wsl_entry(), wsl_entry(distro="Debian", user=None)],
            "sourceServerWorkspaceHistory": [
                {"workspacePath": "/p", "workspaceIdentity": SRV, "sourceServerId": "srv1"}]})
        rows = zusage._auto_targets({})
        by_label = {r["host_label"]: r for r in rows}
        self.assertEqual(by_label["wsl:Ubuntu"]["identities"], [W])
        self.assertEqual(by_label["wsl:Debian"]["identities"], ["remote:wsl:Debian:/p"])

    def test_two_servers_on_one_channel_stay_ambiguous(self):
        # 同一路径握手出两个 sourceServerId、却只有一条通道：「每路径唯一服务器」这道过滤
        # 必须独立承重——不能只靠「多通道命中」的歧义兜住（上一条用例两种歧义同时在场）。
        pwd = entry("gpu.example.com", "/srv/proj")
        pwd["target"]["passwordCredentialKey"] = "secret-ref"
        write_setting(self.tmp.name, {
            "lastWorkspaceSession": [pwd],
            "sourceServerWorkspaceHistory": [
                {"workspacePath": "/srv/proj", "workspaceIdentity": "remote:server:srv1:/srv/proj",
                 "sourceServerId": "srv1"},
                {"workspacePath": "/srv/proj", "workspaceIdentity": "remote:server:srv2:/srv/proj",
                 "sourceServerId": "srv2"}]})
        rows = zusage._auto_targets({})
        self.assertEqual(rows[0]["identities"], ["remote:ssh:gpu.example.com:22:u:/srv/proj"])
        for ident in ("remote:server:srv1:/srv/proj", "remote:server:srv2:/srv/proj"):
            self.assertNotIn(ident, zusage._remote_setup({})["identities"])

    def test_case_sensitive_merge_keys_split_channels(self):
        # Docker 容器名与 WSL 用户名大小写敏感：仅大小写不同的名字是不同目标，
        # 不能并成一条通道（否则会拿 dev 的家目录查 DEV 的库 / 进 Box 容器查 box）。
        write_setting(self.tmp.name, {"lastWorkspaceSession": [
            docker_entry(container="box", path="/a"),
            docker_entry(container="Box", path="/b", identity="remote:docker:Box:/b"),
            wsl_entry(user="dev", path="/a"),
            wsl_entry(user="DEV", path="/b", identity="remote:wsl:Ubuntu:DEV:/b")]})
        rows = zusage._auto_targets({})
        self.assertEqual(len(rows), 4)
        by_argv = {tuple(r["ssh_argv"]): r["identities"] for r in rows}
        self.assertEqual(by_argv[("docker", "exec", "-i", "box")], ["remote:docker:box:/a"])
        self.assertEqual(by_argv[("docker", "exec", "-i", "Box")], ["remote:docker:Box:/b"])
        self.assertEqual(by_argv[("wsl.exe", "-d", "Ubuntu", "-u", "dev", "--exec")],
                         ["remote:wsl:Ubuntu:dev:/a"])
        self.assertEqual(by_argv[("wsl.exe", "-d", "Ubuntu", "-u", "DEV", "--exec")],
                         ["remote:wsl:Ubuntu:DEV:/b"])

    def test_server_history_entry_without_workspace_path_skipped(self):
        # sourceServerWorkspaceHistory 的 workspaceIdentity/sourceServerId 均为 optional：
        # 缺路径的条目无法按路径关联传输通道，跳过（归一 "/" 不与其它条目碰撞）。
        write_setting(self.tmp.name, {
            "lastWorkspaceSession": [wsl_entry()],
            "sourceServerWorkspaceHistory": [
                {"workspaceIdentity": SRV, "sourceServerId": "srv1"},
                {"workspaceIdentity": "remote:server:srv2:/p", "sourceServerId": ""}]})
        rows = zusage._auto_targets({})
        self.assertEqual(rows[0]["identities"], [W])

    def test_server_history_binds_ssh_channel_too(self):
        # 3.16 的 SSH 会话同样握手升级为 server 身份：路径关联对 ssh 通道一致生效。
        write_setting(self.tmp.name, {
            "lastWorkspaceSession": [entry("a")],
            "sourceServerWorkspaceHistory": [
                {"workspacePath": "/p", "workspaceIdentity": "remote:server:srv1:/p",
                 "sourceServerId": "srv1"}]})
        rows = zusage._auto_targets({})
        self.assertEqual(rows[0]["identities"], [A, "remote:server:srv1:/p"])


class SetupTests(IsolatedTests):
    def test_empty_auto_does_not_read_real_home(self):
        self.assertIsNone(zusage._remote_setup({}))

    def test_enabled_false_disables_legacy_ssh_not_auto(self):
        write_setting(self.tmp.name, {"lastWorkspaceSession": [entry("a")]})
        setup = zusage._remote_setup({"remote": {"enabled": False, "ssh": "ssh placeholder"}})
        self.assertEqual(len(setup["targets"]), 1)
        self.assertIsNone(setup["default"])
        self.assertIsNone(zusage._remote_setup({"remote": {"enabled": False, "auto": False,
                                                           "targets": [{"ssh": "ssh a", "identity": A}]}}))

    def test_targets_available_in_auto_and_manual_and_override(self):
        write_setting(self.tmp.name, {"lastWorkspaceSession": [entry("a")]})
        for enabled in (False, True):
            setup = zusage._remote_setup({"remote": {"enabled": enabled, "python": "/venv/python",
                "script": "~/custom usage.py", "timeout_s": 3,
                "targets": [{"ssh": "ssh override", "identities": [A]}]}})
            rc = setup["targets"][setup["identities"][A]]
            self.assertEqual(rc["ssh_argv"], ["ssh", "override"])
            self.assertEqual((rc["python"], rc["script"], rc["timeout_s"]), ("/venv/python", "~/custom usage.py", 3))

    def test_stable_key_after_insert_remove_reorder_workspace(self):
        write_setting(self.tmp.name, {"lastWorkspaceSession": [entry("b")]})
        before = zusage._remote_setup({})["identities"][B]
        write_setting(self.tmp.name, {"lastWorkspaceSession": [entry("a"), entry("b", "/z"), entry("b")]})
        self.assertEqual(zusage._remote_setup({})["identities"][B], before)
        one = {"ssh": "ssh a", "identity": A}
        two = {"ssh": "ssh b", "identity": B}
        s1 = zusage._remote_setup({"remote": {"enabled": True, "auto": False, "targets": [one, two]}})
        s2 = zusage._remote_setup({"remote": {"enabled": True, "auto": False, "targets": [two, one]}})
        self.assertEqual(s1["identities"], s2["identities"])

    def test_recursion_guard_covers_manual_and_auto(self):
        write_setting(self.tmp.name, {"lastWorkspaceSession": [entry("a")]})
        with mock.patch.dict(os.environ, {"ZUSAGE_REMOTE_CHILD": "1"}):
            for cfg in ({}, {"remote": {"enabled": True, "ssh": "ssh a"}},
                        {"remote": {"targets": [{"ssh": "ssh a", "identity": A}]}}):
                self.assertIsNone(zusage._remote_setup(cfg))

    def test_bad_target_does_not_disable_healthy_target(self):
        setup = zusage._remote_setup({"remote": {"targets": [
            {"identity": A}, {"ssh": "ssh broken", "timeout_s": "invalid"},
            {"ssh": "ssh good", "identity": B}]}})
        self.assertEqual(len(setup["targets"]), 1)


class ExecTests(IsolatedTests):
    def rc(self, channel=None, **kwargs):
        return zusage._normalize_remote_entry({"ssh": channel or ["ssh", "box"], **kwargs})

    def test_ssh_command_is_shell_quoted_and_tilde_keeps_home(self):
        rc = self.rc(script="~/folder/usage 'quoted'; touch nope.py", python="/path with space/python")
        with mock.patch.object(zusage.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, b'{"recent":[]}\n', b'')) as run:
            zusage._remote_exec(["s"], rc, "key")
        cmd = run.call_args.args[0]
        self.assertEqual(len(cmd), 3)
        args = shlex.split(cmd[-1])
        self.assertEqual(args[:3], ["env", "ZUSAGE_REMOTE_CHILD=1", "/path with space/python"])
        self.assertEqual(args[3], "$HOME/folder/usage 'quoted'; touch nope.py")
        self.assertEqual(args[-2:], ["json", "s"])

    def test_generic_channels_use_env_argv_and_expand_tilde_in_python(self):
        for channel in (["docker", "exec", "-i", "box"], ["wsl", "-d", "Ubuntu"],
                        ["wsl.exe", "-d", "Ubuntu", "-u", "dev", "--exec"],
                        ["kubectl", "exec", "-i", "pod", "--"]):
            with mock.patch.object(zusage.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, b'{}\n', b'')) as run:
                zusage._remote_exec(["s"], self.rc(channel, script="~/space folder/zusage.py"), "key")
            args = run.call_args.args[0]
            self.assertEqual(args[:len(channel)], channel)
            self.assertEqual(args[len(channel):len(channel)+2], ["env", "ZUSAGE_REMOTE_CHILD=1"])
            self.assertIn("-c", args)
            self.assertIn("~/space folder/zusage.py", args)

    def test_remote_exec_hides_console(self):
        # issue #227：无控制台宿主（注入泵 windowsHide 拉起的 serve）里每次 SSH
        # 远程查询都会给 ssh 新分配可见控制台；路径平台无关，POSIX 取 0 与不传等价。
        flags = {"CREATE_NO_WINDOW": 0x08000000}
        probe = mock.Mock(return_value=subprocess.CompletedProcess([], 0, b'{"recent":[]}\n', b''))
        with mock.patch.multiple(zusage.subprocess, create=True, **flags), \
                mock.patch.object(zusage.subprocess, "run", probe):
            by, today, err = zusage._remote_exec(["s"], self.rc(), "key")
        self.assertEqual(probe.call_args.kwargs["creationflags"], 0x08000000)
        self.assertIsNone(err)

    def test_missing_script_or_python_and_error_payload(self):
        for result in (subprocess.CompletedProcess([], 2, b'', b"python3: can't open file: missing zusage.py"),
                       subprocess.CompletedProcess([], 127, b'', b'python3: not found'),
                       subprocess.CompletedProcess([], 0, b'{"error":"missing schema"}\n', b'')):
            with mock.patch.object(zusage.subprocess, "run", return_value=result):
                by, today, err = zusage._remote_exec(["s"], self.rc(), "key")
            self.assertEqual(by, {})
            self.assertIsNone(today)
            self.assertTrue(err)

    def test_banner_known_sids_and_legacy_zero(self):
        payload = {"known_sids": ["s"], "recent": [{"sid": "s", "requests": 0}], "today": {"requests": 1}}
        with mock.patch.object(zusage.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, b'banner\n'+json.dumps(payload).encode(), b'')):
            by, today, err = zusage._remote_exec(["s"], self.rc(), "key")
        self.assertEqual(by["s"]["remote_target"], "key")
        self.assertIsNone(err)
        self.assertEqual(today, {"requests": 1})


class FetchTests(IsolatedTests):
    def test_auto_unknown_local_sid_never_probed(self):
        write_setting(self.tmp.name, {"lastWorkspaceSession": [entry("a")]})
        setup = zusage._remote_setup({})
        with mock.patch.object(zusage, "_remote_exec") as run:
            self.assertEqual(zusage._remote_fetch(["s"], set(), setup), ({}, {}, {}))
            zusage._remote_fetch(["s"], set(), setup, scopes=[("s", "/local")])
        run.assert_not_called()

    def test_same_sid_two_remote_scopes_and_local_collision(self):
        setup = self.setup_targets()
        def fake(sids, rc, key):
            return {"s": {"sid": "s", "requests": 10 if key == setup["identities"][A] else 20}}, {"requests": 1}, None
        with mock.patch.object(zusage, "_remote_exec", side_effect=fake):
            by, today, errs = zusage._remote_fetch(["s"], {"s"}, setup, scopes=[("s", A), ("s", B)])
        self.assertEqual(by[("s", A)]["requests"], 10)
        self.assertEqual(by[("s", B)]["requests"], 20)
        self.assertEqual(len(today), 2)

    def test_error_cache_keeps_reason_and_isolated_per_target(self):
        setup = self.setup_targets()
        calls = []
        def fake(sids, rc, key):
            calls.append(key)
            return {}, None, "offline" if key == setup["identities"][A] else None
        with mock.patch.object(zusage, "_remote_exec", side_effect=fake):
            by, _, errs = zusage._remote_fetch(["s"], set(), setup, scopes=[("s", A)])
            by2, _, errs2 = zusage._remote_fetch(["s"], set(), setup, scopes=[("s", A), ("s", B)])
        self.assertEqual(len(calls), 2)
        self.assertEqual(by2[("s", A)]["remote_error"], "offline")
        self.assertTrue(by2[("s", A)]["remote_missing"])
        self.assertEqual(errs2[setup["identities"][A]], "offline")
        self.assertNotIn(setup["identities"][B], errs2)
        self.assertEqual(zusage._REMOTE_NEG[("s", setup["identities"][A])][1], zusage._REMOTE_NEG_TTL_ERR)
        self.assertEqual(zusage._REMOTE_NEG[("s", setup["identities"][B])][1], zusage._REMOTE_NEG_TTL_OK)

    def _assert_budget_exhausted_target_is_not_cached(self, **path):
        """总预算被前面的慢目标吃光时，排队的目标并没有真正查询。这一拍照常报「budget exhausted」，但它是本机
        调度的结果而不是远端事实，不能写进负缓存——否则那个目标 60 秒内不再被查询。变异：把 `unattempted` 的
        判断去掉（恢复成无条件写负缓存），第二拍的重试断言变红。`scopes` 与 `routes` 两条入参路径共用这一段
        写负缓存的代码，各钉一次。"""
        ids = [A, B, "remote:ssh:c:22:u:/p", "remote:ssh:d:22:u:/p", "remote:ssh:e:22:u:/p"]
        setup = zusage._remote_setup({"remote": {"auto": False, "enabled": True, "targets": [
            {"ssh": ["ssh", "u@" + host], "identity": ident} for host, ident in zip("abcde", ids)]}})
        keys = [setup["identities"][i] for i in ids]
        sids = ["s_" + k for k in "abcde"]
        calls = []

        def fake(sids_, rc, key):
            calls.append(key)
            if key in keys[:4]:
                time.sleep(rc["timeout_s"] + 0.05)     # 前四个目标占住全部工作线程，直到预算用完
                return {}, None, "ssh timed out"
            return {sids_[0]: {"sid": sids_[0], "requests": 7}}, {"requests": 7}, None

        scoped = "scopes" in path
        row = (lambda by, i: by[(sids[i], ids[i])]) if scoped else (lambda by, i: by[sids[i]])   # 两条路径的返回值键不同
        with mock.patch.object(zusage, "_REMOTE_BUDGET_S", 0.2), mock.patch.object(zusage, "_remote_exec", side_effect=fake):
            by, _, errs = zusage._remote_fetch(sids, set(), setup, **path)
            self.assertEqual(errs[keys[4]], "remote query budget exhausted")
            if scoped:
                self.assertTrue(row(by, 4)["remote_missing"])                        # scopes 路径：没查到的会话给一条带标记的行
            self.assertNotIn((sids[4], keys[4]), zusage._REMOTE_NEG)                 # 没轮到：不进负缓存
            self.assertEqual(zusage._REMOTE_NEG[(sids[0], keys[0])][1], zusage._REMOTE_NEG_TTL_ERR)   # 真正失败的照常进
            self.assertEqual(calls.count(keys[4]), 0)
            by2, _, _ = zusage._remote_fetch(sids, set(), setup, **path)             # 下一拍：第五个目标被重新查询
            self.assertEqual(calls.count(keys[4]), 1)
            self.assertEqual(row(by2, 4)["requests"], 7)

    def test_budget_exhausted_target_is_not_cached_as_remote_failure(self):
        self._assert_budget_exhausted_target_is_not_cached(scopes=list(zip(["s_" + k for k in "abcde"],
                                                                          [A, B, "remote:ssh:c:22:u:/p", "remote:ssh:d:22:u:/p", "remote:ssh:e:22:u:/p"])))

    def test_budget_exhausted_target_is_not_cached_on_the_routes_path(self):
        # 旧请求按会话到目标的路由表解析目标（routes）：入参形状不同，写负缓存的代码是同一段，单独钉一次
        ids = [A, B, "remote:ssh:c:22:u:/p", "remote:ssh:d:22:u:/p", "remote:ssh:e:22:u:/p"]
        setup = zusage._remote_setup({"remote": {"auto": False, "enabled": True, "targets": [
            {"ssh": ["ssh", "u@" + host], "identity": ident} for host, ident in zip("abcde", ids)]}})
        self._assert_budget_exhausted_target_is_not_cached(
            routes=dict(zip(["s_" + k for k in "abcde"], [setup["identities"][i] for i in ids])))
    def test_unknown_scope_stub_and_legacy_local_precedence(self):
        setup = self.setup_targets()
        with mock.patch.object(zusage, "_remote_exec") as run:
            by, _, _ = zusage._remote_fetch(["s"], set(), setup, scopes=[("s", "remote:ssh:unknown:22:u:/p")])
            row = next(iter(by.values()))
            self.assertTrue(row["remote_missing"])
            self.assertEqual(row["remote_target"], "")
            zusage._remote_fetch(["s"], {"s"}, setup)
        run.assert_not_called()

    def test_wsl_and_server_identities_route_without_ssh_channel(self):
        # 3.15.x wsl 直连身份（remote:wsl:）与 3.16 升级身份（remote:server:）都按
        # 整串路由到各自通道；未知前缀（remote:ftp:）不属于免交互白名单，stub 不查。
        write_setting(self.tmp.name, {"lastWorkspaceSession": [
            wsl_entry(identity=SRV), {"kind": "remote", "workspacePath": "/p",
                                      "target": {"kind": "wsl", "distro": "Debian"},
                                      "workspaceIdentity": "remote:wsl:Debian:/p"}]})
        setup = zusage._remote_setup({})
        srv_key = setup["identities"][SRV]
        debian_key = setup["identities"]["remote:wsl:Debian:/p"]
        self.assertNotEqual(srv_key, debian_key)
        self.assertIn("wsl.exe", setup["targets"][srv_key]["ssh_argv"][0])
        calls = []

        def fake(sids, rc, key):
            calls.append(key)
            return {sids[0]: {"sid": sids[0], "requests": 7}}, {}, None

        with mock.patch.object(zusage, "_remote_exec", side_effect=fake):
            by, _, _ = zusage._remote_fetch(["s", "t"], set(), setup,
                                            scopes=[("s", SRV), ("t", "remote:wsl:Debian:/p"),
                                                    ("u", "remote:ftp:x:/p")])
        self.assertEqual(by[("s", SRV)]["requests"], 7)
        self.assertEqual(by[("t", "remote:wsl:Debian:/p")]["requests"], 7)
        self.assertEqual(set(calls), {srv_key, debian_key})
        self.assertTrue(by[("u", "remote:ftp:x:/p")]["remote_missing"])
        self.assertEqual(by[("u", "remote:ftp:x:/p")]["remote_target"], "")

    def test_316_server_history_identity_routes_over_wsl_channel(self):
        # 端到端：目标表只有 legacy 身份，窗口发来 sourceServerWorkspaceHistory 里的
        # server 身份——修复前这正是 "remote target not configured" 的实机复现路径。
        write_setting(self.tmp.name, {
            "lastWorkspaceSession": [wsl_entry()],
            "sourceServerWorkspaceHistory": [
                {"workspacePath": "/p", "workspaceIdentity": SRV, "sourceServerId": "srv1"}]})
        setup = zusage._remote_setup({})
        key = setup["identities"][SRV]
        self.assertEqual(setup["targets"][key]["ssh_argv"],
                         ["wsl.exe", "-d", "Ubuntu", "-u", "dev", "--exec"])
        calls = []

        def fake(sids, rc, k):
            calls.append(k)
            return {sids[0]: {"sid": sids[0], "requests": 5}}, {}, None

        with mock.patch.object(zusage, "_remote_exec", side_effect=fake):
            by, _, _ = zusage._remote_fetch(["s"], set(), setup, scopes=[("s", SRV)])
        self.assertEqual(calls, [key])
        self.assertEqual(by[(("s"), SRV)]["requests"], 5)

    def test_parallel_channels_one_exception_does_not_block_healthy(self):
        setup = self.setup_targets()
        barrier = threading.Barrier(2)
        def fake(sids, rc, key):
            barrier.wait(timeout=1)
            if key == setup["identities"][A]:
                raise ValueError("bad response")
            return {"s": {"sid": "s", "requests": 5}}, {}, None
        with mock.patch.object(zusage, "_remote_exec", side_effect=fake):
            by, _, errs = zusage._remote_fetch(["s"], set(), setup, scopes=[("s", A), ("s", B)])
        self.assertEqual(by[("s", B)]["requests"], 5)
        self.assertIn("bad response", by[("s", A)]["remote_error"])

    def test_timeout_budget_is_bounded_with_queued_targets(self):
        targets = [{"ssh": "ssh host" + str(i), "identity": "remote:ssh:h" + str(i) + ":22:u:/p"}
                   for i in range(8)]
        setup = zusage._remote_setup({"remote": {"targets": targets, "timeout_s": 100}})
        scopes = [("s", target["identity"]) for target in targets]
        active, maximum = 0, 0
        lock = threading.Lock()
        def fake(sids, rc, key):
            nonlocal active, maximum
            self.assertLessEqual(rc["timeout_s"], 6)
            with lock:
                active += 1
                maximum = max(maximum, active)
            time.sleep(0.01)
            with lock:
                active -= 1
            return {}, None, "timeout"
        with mock.patch.object(zusage, "_remote_exec", side_effect=fake):
            by, _, errs = zusage._remote_fetch(["s"], set(), setup, scopes=scopes)
        self.assertEqual(len(by), 8)
        self.assertEqual(len(errs), 8)
        self.assertLessEqual(maximum, 4)
        self.assertGreater(maximum, 1)

    def test_timeout_and_budget_exhaustion_are_error_not_absence(self):
        rc = zusage._normalize_remote_entry({"ssh": "ssh a"})
        with mock.patch.object(zusage.subprocess, "run", side_effect=subprocess.TimeoutExpired("ssh", 6)):
            _, _, err = zusage._remote_exec(["s"], rc, "key")
        self.assertIn("timeout", err)
        setup = self.setup_targets()
        with mock.patch.object(zusage.time, "monotonic", side_effect=[100, 107, 107]), \
                mock.patch.object(zusage, "_remote_exec") as run:
            by, _, errs = zusage._remote_fetch(["s"], set(), setup, scopes=[("s", A), ("s", B)])
        run.assert_not_called()
        self.assertEqual(len(errs), 2)
        self.assertTrue(all("budget exhausted" in row["remote_error"] for row in by.values()))
        self.assertTrue(all(value[1] == zusage._REMOTE_NEG_TTL_ERR for value in zusage._REMOTE_NEG.values()))

    def test_same_sid_local_and_remote_snapshot_precedence(self):
        con = sqlite3.connect(":memory:")
        con.row_factory = sqlite3.Row
        spec = importlib.util.spec_from_file_location("rate_schema", ROOT / "tests/test_statusbar_rate.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        con.executescript(mod.SCHEMA)
        con.execute("insert into session(id,title) values ('s','local')")
        cfg = {"context_window": 1, "remote": {"targets": [{"ssh": "ssh a", "identity": A}]}}
        with mock.patch.object(zusage, "connect", return_value=con), \
                mock.patch.object(zusage, "load_config", return_value=cfg), \
                mock.patch.object(zusage, "_remote_exec", return_value=({"s": {"sid": "s", "requests": 99}}, {}, None)):
            payload = zusage.snapshot("s", [{"sid": "s", "workspaceIdentity": "/local"},
                                           {"sid": "s", "workspaceIdentity": A}])
        scoped = {row.get("workspace_identity"): row for row in payload["recent"] if row.get("workspace_identity")}
        self.assertEqual(scoped["/local"]["title"], "local")
        self.assertFalse(scoped["/local"].get("remote"))
        self.assertEqual(scoped[A]["requests"], 99)

    def test_error_cache_expires_and_success_clears(self):
        setup = self.setup_targets()
        key = setup["identities"][A]
        zusage._REMOTE_NEG[("s", key)] = (0, 1, "old")
        with mock.patch.object(zusage, "_remote_exec", return_value=({"s": {"sid": "s"}}, {}, None)):
            by, _, errs = zusage._remote_fetch(["s"], set(), setup, scopes=[("s", A)])
        self.assertNotIn(("s", key), zusage._REMOTE_NEG)
        self.assertFalse(by[("s", A)].get("remote_missing"))
        self.assertEqual(errs, {})


class ProtocolSnapshotTests(IsolatedTests):
    def test_parse_routes_and_json(self):
        self.assertEqual(zusage._parse_routes("s@a0,bad@UPPER,nope"), {"s": "a0"})
        self.assertEqual(zusage._parse_query("s|s@a0"), ("s", {"s": "a0"}))
        request = {"sids": ["s"], "scopes": [{"sid": "s", "workspaceIdentity": A}]}
        self.assertEqual(zusage._parse_query(json.dumps(request)), ("s", request["scopes"]))

    def test_main_and_serve_json_equal_without_db(self):
        cfg = {"context_window": 128000, "remote": {"targets": [{"ssh": "ssh a", "identity": A}]}}
        request = json.dumps({"sids": ["s"], "scopes": [{"sid": "s", "workspaceIdentity": A}]})
        def fake(sids, rc, key):
            return {"s": {"sid": "s", "requests": 42}}, {"requests": 8}, None
        outputs = []
        with mock.patch.object(zusage, "load_config", return_value=cfg), \
                mock.patch.object(zusage, "connect", side_effect=sqlite3.OperationalError("no local db")), \
                mock.patch.object(zusage, "_remote_exec", side_effect=fake):
            for resident in (False, True):
                out = io.StringIO()
                with mock.patch.object(zusage.sys, "stdout", out), mock.patch.object(zusage.sys, "stdin", io.StringIO(request + "\n")):
                    zusage.main(["serve"] if resident else ["json", request])
                outputs.append(json.loads(out.getvalue()))
        self.assertEqual(outputs[0], outputs[1])
        row = next(r for r in outputs[0]["recent"] if r.get("workspace_identity") == A)
        self.assertEqual(row["requests"], 42)
        self.assertEqual(outputs[0]["local_error"], "no local db")

    def test_main_and_serve_preserve_remote_when_local_detail_table_missing(self):
        spec = importlib.util.spec_from_file_location("local_detail_schema", ROOT / "tests/test_statusbar_rate.py")
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        cfg = {"context_window": 128000, "remote": {"auto": False, "enabled": True,
               "targets": [{"ssh": "ssh a", "identity": A}]}}
        request = json.dumps({"sids": ["s"], "scopes": [{"sid": "s", "workspaceIdentity": A}]})
        for resident in (False, True):
            for latest in (False, True):
                with self.subTest(resident=resident, latest=latest):
                    con = sqlite3.connect(":memory:")
                    con.row_factory = sqlite3.Row
                    con.executescript(mod.SCHEMA)
                    con.execute("insert into session(id,title) values ('local','local')")
                    if latest:
                        con.execute("insert into model_usage(id,session_id,status,completed_at) values ('r','local','completed',1)")
                    con.execute("drop table tool_usage")
                    zusage._AGG_CACHE.clear()
                    out = io.StringIO()
                    with mock.patch.object(zusage, "connect", return_value=con), \
                            mock.patch.object(zusage, "load_config", return_value=cfg), \
                            mock.patch.object(zusage, "_remote_exec", return_value=({"s": {"sid": "s", "requests": 42}}, {"requests": 8}, None)) as remote, \
                            mock.patch.object(zusage.sys, "stdout", out), \
                            mock.patch.object(zusage.sys, "stdin", io.StringIO(request + "\n")):
                        zusage.main(["serve"] if resident else ["json", request])
                    payload = json.loads(out.getvalue())
                    remote.assert_called_once()
                    self.assertNotIn("error", payload)
                    self.assertIn("tool_usage", payload["local_error"])
                    row = next(r for r in payload["recent"] if r.get("workspace_identity") == A)
                    self.assertEqual(row["requests"], 42)
                    self.assertEqual(payload["remote_today"][row["remote_target"]], {"requests": 8})

    def test_light_local_failure_preserves_remote(self):
        cfg = {"context_window": 128000, "remote": {"targets": [{"ssh": "ssh a", "identity": A}]}}
        con = mock.Mock()
        class _cursor(list):          # 兼具真实 sqlite 游标两种用法：可迭代 + fetchone
            def fetchone(self):
                return self[0] if self else None
        con.execute.return_value = _cursor([(0, 0)])   # 今日活动跨度（尚无请求）
        local_rows = [("local" + str(i), 10-i) for i in range(6)]
        with mock.patch.object(zusage, "connect", return_value=con), \
                mock.patch.object(zusage, "load_config", return_value=cfg), \
                mock.patch.object(zusage, "_today_usage", return_value=(0,) * 11), \
                mock.patch.object(zusage, "_scan_session_ids", return_value=local_rows), \
                mock.patch.object(zusage, "_session_snapshot", side_effect=lambda c, s, cfg: zusage._empty_snapshot(s, cfg)), \
                mock.patch.object(zusage, "_light_snapshot", side_effect=sqlite3.OperationalError("light query failed")), \
                mock.patch.object(zusage, "_remote_exec", return_value=({"s": {"sid": "s", "requests": 42}}, {}, None)):
            payload = zusage.snapshot("s", [{"sid": "s", "workspaceIdentity": A}])
        self.assertEqual(payload["local_error"], "light query failed")
        self.assertEqual(payload["recent"][0]["requests"], 42)
        self.assertEqual(next(r for r in payload["recent"] if r["sid"] == "local5")["requests"], 0)

    def test_json_empty_scopes_never_uses_manual_fallback(self):
        cfg = {"context_window": 128000, "remote": {"enabled": True, "auto": False, "ssh": "ssh a"}}
        request = json.dumps({"sids": ["s"], "scopes": []})
        for resident in (False, True):
            out = io.StringIO()
            with mock.patch.object(zusage, "connect", side_effect=sqlite3.OperationalError("no db")), \
                    mock.patch.object(zusage, "load_config", return_value=cfg), \
                    mock.patch.object(zusage, "_remote_exec") as remote, \
                    mock.patch.object(zusage.sys, "stdout", out), \
                    mock.patch.object(zusage.sys, "stdin", io.StringIO(request + "\n")):
                zusage.main(["serve"] if resident else ["json", request])
            remote.assert_not_called()
            self.assertNotIn("error", json.loads(out.getvalue()))

    def test_unknown_remote_scope_without_setup_is_scoped_stub(self):
        with mock.patch.object(zusage, "load_config", return_value={"context_window": 1}), \
                mock.patch.object(zusage, "connect", side_effect=sqlite3.OperationalError("no db")):
            payload = zusage.snapshot("s", [{"sid": "s", "workspaceIdentity": A}])
        row = payload["recent"][0]
        self.assertEqual(row["workspace_identity"], A)
        self.assertEqual(row["remote_target"], "")
        self.assertTrue(row["remote_missing"])


if __name__ == "__main__":
    unittest.main()
