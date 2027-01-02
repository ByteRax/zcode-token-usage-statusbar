#!/usr/bin/env python3
"""Register a SYNTHETIC api-key provider in the ISOLATED ZCode instance (loopback fake endpoint).

Writes $TR2_HOME/.zcode/v2/provider_config.json only (never the real HOME). The provider
points at 127.0.0.1:$TR2_MODEL_PORT (fake_openai.py); nothing leaves the machine. Refuses
while the app is running.

Usage: python3 -B tr2iso_provider.py
"""
import json
import os
import socket
import sys

import roots

HOM = roots.require_home()
P = HOM + "/.zcode/v2/provider_config.json"
PROVIDER = "synthetic-local"
MODEL = "synthetic-a"
MODELS = ["synthetic-a", "synthetic-b", "synthetic-c"]


def main():
    # realpath(TR2_HOME) must stay the roots-provided synthetic HOME and never be the
    # caller's real HOME.
    if os.path.realpath(HOM) == roots.real_home():
        sys.exit("refusing: TR2_HOME resolves to the real HOME")
    s = socket.socket()
    s.settimeout(0.5)
    try:
        if s.connect_ex(("127.0.0.1", roots.cdp_port())) == 0:
            sys.exit("refusing: isolated app is running; stop it first (tr2iso.sh stop)")
    finally:
        s.close()
    data = {"schemaVersion": 1, "config": {}}
    if os.path.exists(P):
        with open(P, encoding="utf-8") as f:
            try:
                data = json.load(f)
            except ValueError:
                data = {"schemaVersion": 1, "config": {}}
    cfg = data.setdefault("config", {})
    pcr = cfg.setdefault("providerConfigRules", {})
    rules = [r for r in pcr.get("providerRules", []) if r.get("providerId") != PROVIDER]
    rules.append({
        "providerId": PROVIDER, "providerName": "Synthetic Loopback", "enabled": True,
        "config": {
            "group": "standard-personal",
            "access": {"type": "api-key", "apiKey": "sk-synthetic-loopback-not-a-real-key"},
            "api": {"type": "openai-chat-completions", "baseUrl": "http://127.0.0.1:%d/v1" % roots.model_port()},
            "personalModelIds": MODELS, "modelOrder": MODELS,
        },
    })
    pcr["providerRules"] = rules
    mcr = cfg.setdefault("modelConfigRules", {"providerModelRules": [], "manualProviderModelRules": []})
    mcr["providerModelRules"] = [r for r in mcr.get("providerModelRules", []) if r.get("providerId") != PROVIDER]
    for m in MODELS:
        mcr["providerModelRules"].append({"providerId": PROVIDER, "modelId": m, "config": {"enabled": True}})
    mcr.setdefault("manualProviderModelRules", [])
    tmp = P + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, P)
    print("provider written:", PROVIDER, "model:", MODEL, "->", P)


if __name__ == "__main__":
    main()
