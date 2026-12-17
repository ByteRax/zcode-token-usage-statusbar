#!/usr/bin/env node
/* Theme package loader used only by tests/test_theme_pkg.py (node subprocess).
 *
 * Usage: node pkg-loader.cjs --entry <pkg.js> [--dep <id>=<pkg.js>]... [--activate] [--boot-version <v>]
 *
 * Per spec §3.1: each package file evaluates (vm, empty sandbox) to a factory
 * `(function (__raxRequire, __raxExports) { ... })`. The loader:
 *   1. loads every --dep first in its own empty sandbox, calls the factory with
 *      a recording require and freezes the resulting exports object;
 *   2. loads the entry package the same way;
 *   3. reports sandbox global leaks (own property names that appeared on any
 *      sandbox), the recorded require topology, and the export faces as JSON;
 *   4. with --activate, calls entry.pkg.activate(boot) and probes the instance.
 *      boot.version defaults to the entry's own pkg.version; --boot-version
 *      overrides it to prove the entry accepts/rejects a host-claimed version.
 * Exits 0 on success (machine-readable JSON on stdout), 1 on loader errors.
 */
"use strict";
const fs = require("fs");
const vm = require("vm");

function parseArgs(argv) {
  const out = { entry: null, deps: [], activate: false, bootVersion: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--entry") out.entry = argv[++i];
    else if (a === "--dep") out.deps.push(argv[++i]);
    else if (a === "--activate") out.activate = true;
    else if (a === "--boot-version") out.bootVersion = argv[++i];
    else throw new Error("unknown argument: " + a);
  }
  if (!out.entry) throw new Error("--entry is required");
  return out;
}

function evalFactory(file) {
  const code = fs.readFileSync(file, "utf8");
  const sandbox = {};
  vm.createContext(sandbox);
  const factory = vm.runInNewContext(code, sandbox, { filename: file });
  return { factory, sandbox };
}

function callFactory(factory, registry, log) {
  const exportsObj = {};
  const requireFn = (id) => {
    log.requires.push(id);
    if (!Object.prototype.hasOwnProperty.call(registry, id)) {
      throw new Error("unknown dependency: " + id);
    }
    return registry[id];
  };
  factory(requireFn, exportsObj);
  return exportsObj;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const registry = {};
  const log = { ok: false, requires: [], deps: {}, entry: null, error: null };

  for (const spec of opts.deps) {
    const eq = spec.indexOf("=");
    if (eq <= 0) throw new Error("--dep expects <id>=<file>, got: " + spec);
    const id = spec.slice(0, eq);
    const file = spec.slice(eq + 1);
    const { factory, sandbox } = evalFactory(file);
    const exportsObj = callFactory(factory, registry, log);
    Object.freeze(exportsObj);
    registry[id] = exportsObj;
    log.deps[id] = {
      exportKeys: Object.keys(exportsObj).sort(),
      sandboxKeys: Object.getOwnPropertyNames(sandbox).sort(),
      exportsFrozen: Object.isFrozen(exportsObj)
    };
  }

  const entry = evalFactory(opts.entry);
  const entryExports = callFactory(entry.factory, registry, log);
  log.entry = {
    factoryType: typeof entry.factory,
    exportKeys: Object.keys(entryExports).sort(),
    sandboxKeys: Object.getOwnPropertyNames(entry.sandbox).sort(),
    exportsFrozen: false
  };

  if (opts.activate) {
    const pkg = entryExports.pkg;
    if (!pkg || typeof pkg.activate !== "function") {
      throw new Error("entry package does not export pkg.activate");
    }
    const boot = {
      instance: "probe",
      nonce: "a0a1a2a3",
      themeId: (pkg && pkg.id) || "fixture",
      version: opts.bootVersion || (pkg && pkg.version) || "1.0.0",
      lockDigest: "b0b1b2b3",
      lang: "zh",
      tokens: { scene: {}, color: {} },
      post: function () {}
    };
    const instance = pkg.activate(boot);
    log.entry.activate = {
      instanceType: typeof instance,
      handleType: instance && typeof instance.handle,
      disposeType: instance && typeof instance.dispose,
      handleEcho: instance && typeof instance.handle === "function"
        ? instance.handle({ type: "env", lang: "en" })
        : null,
      meta: pkg.meta || null,
      hostApi: pkg.hostApi === undefined ? null : pkg.hostApi,
      version: pkg.version === undefined ? null : pkg.version
    };
  }

  log.ok = true;
  process.stdout.write(JSON.stringify(log));
}

try {
  main();
} catch (err) {
  process.stdout.write(JSON.stringify({ ok: false, error: String(err && err.message || err) }));
  process.exit(1);
}
