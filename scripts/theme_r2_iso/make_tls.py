#!/usr/bin/env python3
"""Generate a loopback-only TLS trust chain for the isolated instance's HTTPS release origin.

Writes into --out (default: $TR2_ISO_ROOT/tls via roots.py):
  ca.pem / ca.key            self-signed CA (CN=theme-r2-iso-loopback-ca), 30 days
  server.pem / server.key    server cert for 127.0.0.1 + localhost, signed by that CA

No network, no system trust store changes. The app instance picks the CA up via
NODE_EXTRA_CA_CERTS at launch (tr2iso.sh launch does this when ca.pem exists).

Usage: python3 -B make_tls.py [--out DIR]
Side effects: creates the directory and the four files; refuses to overwrite an existing chain.
"""
import argparse
import os
import subprocess
import sys

import roots

SAN = "subjectAltName=IP:127.0.0.1,DNS:localhost"


def run(cmd):
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit("make_tls: %r failed:\n%s%s" % (cmd[0], r.stdout, r.stderr))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=None)
    a = ap.parse_args()
    if a.out:
        out = os.path.abspath(a.out)
    else:
        tls = roots.tls_dir()
        if not tls:
            sys.exit("make_tls: --out not given and TR2_ISO_ROOT is not set — pass --out DIR "
                     "or export the isolated-instance roots (see roots.py)")
        out = os.path.abspath(tls)
    if os.path.exists(os.path.join(out, "ca.pem")):
        print("make_tls: chain already present at", out)
        return 0
    os.makedirs(out, exist_ok=True)
    ca_key = os.path.join(out, "ca.key")
    ca_pem = os.path.join(out, "ca.pem")
    run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes",
         "-keyout", ca_key, "-out", ca_pem, "-days", "30",
         "-subj", "/CN=theme-r2-iso-loopback-ca"])
    server_key = os.path.join(out, "server.key")
    server_csr = os.path.join(out, "server.csr")
    server_pem = os.path.join(out, "server.pem")
    run(["openssl", "req", "-newkey", "rsa:2048", "-nodes",
         "-keyout", server_key, "-out", server_csr, "-subj", "/CN=127.0.0.1"])
    ext = os.path.join(out, "server.ext")
    with open(ext, "w", encoding="utf-8") as f:
        f.write("basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n" + SAN + "\n")
    run(["openssl", "x509", "-req", "-sha256", "-in", server_csr,
         "-CA", ca_pem, "-CAkey", ca_key, "-CAcreateserial",
         "-out", server_pem, "-days", "30", "-extfile", ext])
    os.remove(server_csr)
    os.remove(ext)
    # 自检：证书链可被自身 CA 验证通过才交付
    run(["openssl", "verify", "-CAfile", ca_pem, server_pem])
    print("make_tls: CA+server chain written to", out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
