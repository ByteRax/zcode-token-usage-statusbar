# -*- coding: utf-8 -*-
"""RaxBox Foundation Q08：最小宿主 adapter 开发模板（specs/raxbox-foundation.md §3）。

新宿主适配从复制本模板开始：声明 host_id / label / caps，describe() 调
zusage.registry_host(host_id) 自校验——声明的 caps 必须与 registry 派生逐键一致
才算「通过契约」（registry 是唯一事实源，模板不得发明第二事实源）；probe()
给静态探测结论，不触真实库/网络。

边界（验收矩阵 Q08「无生产自动注册」）：
- 本文件只是测试侧夹具，绝不 import 进 zusage.py / usage_mcp.py 的任何路径；
  只由测试显式加载（反向证明见 tests/test_fake_host_template.py）。
- 数据面只依赖 zusage.registry_host 与标准库；不 import sqlite3 / quota / 凭据路径
  （静态门禁见 tests/test_dependency_gate.py 门 2）。
- 未注册 host：registry_host 返回 None（fail-closed），模板绝不回退 zcode。

直跑自检：python3 -B tests/hosts/fake_host.py
"""
import importlib.util
from pathlib import Path

_REPO = Path(__file__).resolve().parents[2]


def _load_zusage():
    """加载仓库根 zusage.py（可选伴随模块按其自身 try/except 语义降级）。"""
    spec = importlib.util.spec_from_file_location("fake_host_zusage", _REPO / "zusage.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


zusage = _load_zusage()


class FakeHost:
    """最小 adapter 模板：声明式元数据 + registry 契约自校验。

    新宿主实现者把 host_id / label / caps 换成自己宿主的事实；host_id 必须
    已在 zusage.HOSTS / registry 注册（那是产品改动），否则 describe()
    fail-closed——这与 registry 对未知宿主的口径一致，绝不回退 zcode。
    """

    host_id = "zcode"   # 模板默认挂已注册宿主，保证 import 即自检通过
    label = "ZCode"
    caps = {"tokens": True, "tps": True, "tools": True, "cost": True,
            "context": True, "credits": False, "transcript": True}

    def describe(self):
        """宿主注册表条目，与 zusage.registry_host(host_id) 逐键一致。

        声明字段（label/caps）与 registry 派生不一致时抛 AssertionError——
        这就是「通过契约」的判据；未注册 host 抛 ValueError（registry_host
        →None 的 fail-closed 形态）。
        """
        record = zusage.registry_host(self.host_id)
        if record is None:
            raise ValueError(
                "unregistered host %r（registry_host=None，fail-closed；"
                "先在 zusage.HOSTS 注册宿主事实，再实现 adapter）" % (self.host_id,))
        declared = {"host": self.host_id, "label": self.label, "caps": dict(self.caps)}
        if declared != record:
            raise AssertionError(
                "模板声明与 registry 派生不一致（契约不通过）：%r != registry_host(%r)"
                % (declared, self.host_id))
        return declared

    def probe(self):
        """静态探测结论：模板不触真实库/网络，恒自洽可得。"""
        return {"ok": True, "reason": "fake-host template: static self-check only"
                                      " (no real db / network)"}


# 模板级防呆（fail fast）：类定义后立即自校验——describe() 产出的必须是
# registry 内宿主；默认 host_id 未注册时模板自身在这里直接炸，不等问题漂到消费端。
_SELF_TEST_HOST = FakeHost()
_SELF_TEST_RECORD = _SELF_TEST_HOST.describe()
assert _SELF_TEST_RECORD["host"] in zusage.HOSTS, \
    "模板 host 未注册：%r（zusage.HOSTS=%r）" % (_SELF_TEST_RECORD["host"], zusage.HOSTS)
assert zusage.registry_host(_SELF_TEST_RECORD["host"]) is not None

if __name__ == "__main__":
    print("fake_host template ok:", _SELF_TEST_RECORD["host"], "-", _SELF_TEST_RECORD["label"])
