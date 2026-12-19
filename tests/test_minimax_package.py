"""Build and launch the actual preview packages in an isolated directory."""

import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock
from contextlib import closing
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SYNC = ROOT / "scripts/sync_minimax_plugin.py"
MANIFEST = ".minimax-plugin/plugin.json"
BASE = {MANIFEST, "icon.png", "hooks/hooks.json", "hooks/register.tsx", "hooks/metrics.ts",
        "hooks/band.ts", "hooks/panel.ts",
        "hooks/state.ts", "hooks/enhanced.ts", "hooks/register.test.tsx"}
EXTRA = {"usage.mcp.json", "minimax_mcp.py", "minimax_usage.py", "minimax_hover.py", "minimax_hover_card.py",
         "hooks/enhanced.test.tsx", "hooks/performance.ts", "hooks/utilities.ts", "hooks/insights.ts", "hooks/shared.ts",
         "usage_stats.py", "token_pricing.py"}


def read(path):
    return json.loads(path.read_bytes())


class PackageTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.output = self.home / "临时 preview"
        self.basic = self.output / "basic"
        self.enhanced = self.output / "enhanced"
        self.database = self.home / "fixture.sqlite"
        self.env = {name: os.environ[name] for name in ("PATH", "SystemRoot", "WINDIR", "TEMP", "TMP",
                                                        "ELECTRON_RUN_AS_NODE") if name in os.environ}
        self.env.update(HOME=str(self.home), USERPROFILE=str(self.home), ZUSAGE_MINIMAX_DB=str(self.database),
                        PYTHONIOENCODING="utf-8", ZUSAGE_MINIMAX_CN_KEY="fixture-only-dont-copy")

    def sync(self, *options, expected=0):
        result = subprocess.run([sys.executable, "-B", str(SYNC), "--output-dir", str(self.output), *options],
                                env=self.env, cwd=self.home, capture_output=True, timeout=10,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        self.assertEqual(result.returncode, expected, result.stderr)
        self.assertNotIn(b"fixture-only-dont-copy", result.stderr + result.stdout)
        return result

    def test_allowlists_and_entry_points(self):
        self.sync("--check", expected=1)
        self.assertFalse(self.output.exists())
        self.sync()
        self.sync("--check")
        for folder, names in ((self.basic, BASE), (self.enhanced, BASE | EXTRA)):
            self.assertEqual({entry.relative_to(folder).as_posix() for entry in folder.rglob("*") if entry.is_file()}, names)
            for name in names:
                self.assertNotIn(b"fixture-only-dont-copy", (folder / name).read_bytes())
            manifest = read(folder / MANIFEST)
            self.assertEqual(manifest["name"], "minimax-token-usage")
            self.assertEqual(manifest["version"], "0.3.41")
            self.assertEqual(manifest["schemaVersion"], 1)
            self.assertEqual(manifest["hooks"], ["hooks/hooks.json"])
            self.assertEqual(manifest["mcpServers"], [] if folder == self.basic else ["usage.mcp.json"])
            self.assertEqual(read(folder / "hooks/hooks.json"), {"modules": ["./register.tsx"]})
            self.assertTrue((folder / "icon.png").read_bytes().startswith(b"\x89PNG\r\n\x1a\n"))
        for name in BASE:
            data = (self.basic / name).read_bytes()
            self.assertEqual(data, (ROOT / "plugins/minimax-token-usage" / name).read_bytes())
            self.assertNotIn(b"ctx.mcp", data)
            self.assertNotIn(b"minimax-usage", data)
        register = (self.enhanced / "hooks/register.tsx").read_text(encoding="utf-8")
        self.assertEqual(register.count("ctx.mcp.call('minimax-usage', 'usage_summary',"), 8)
        self.assertIn("name: 'resource-monitor'", register)
        self.assertIn("scope: 'resources', session_id: ctx.session.id,", register)
        self.assertIn("...workspaceDriveArg(ctx.session.root || ctx.session.cwd) }", register)
        self.assertNotRegex(register, r"\b\w+\(ctx\s*[,)]")
        self.assertNotIn("queryLocal(", register)
        self.assertIn("ctx.command.register(", register)
        self.assertIn("ctx.prompt.fill(", register)
        self.assertIn("ctx.model.complete(", register)
        self.assertIn("on('tool.result'", register)
        self.assertIn("on('command.run'", register)
        shared = (self.enhanced / "hooks/shared.ts").read_bytes()
        self.assertIn((ROOT / "src/overlay/05-usage-chart-core.js").read_bytes(), shared)
        self.assertNotIn(b"document.createElement", shared)
        self.assertIn((ROOT / "src/overlay/04-rotator-builtin-packs.js").read_bytes(), shared)
        self.assertIn('笔记本电脑'.encode(), shared)
        archive = json.loads((ROOT / 'docs/rotator-packs/extra-packs.json').read_bytes())['packs']
        self.assertGreaterEqual(len(archive), 25)
        self.assertIn(json.dumps(archive, ensure_ascii=False, separators=(',', ':')).encode(), shared)
        self.assertIn(b'export const rotatorPacks = [...ZU_ROTATOR_BUILTIN_PACKS, ...', shared)
        self.assertIn(b'function tpsBand(v)', shared)
        self.assertIn(b'function sysSeverityOf(cfg, frame)', shared)
        self.assertIn(b'function mktCalcSMA(', shared)
        self.assertNotIn(b'mktCredentialMode', shared)
        self.assertIn(b"scope: 'resources'", register.encode())
        self.assertIn(b'return tpsBand(rate)', (self.enhanced / 'hooks/metrics.ts').read_bytes())
        self.assertIn(b'function zuPc4DndActive(', shared)
        self.assertIn(b'export const projectLucideIcons = ', shared)
        self.assertIn(b'export function projectLucideGlyphSource(', shared)
        lucide_line = next(line for line in shared.splitlines() if line.startswith(b'export const projectLucideIcons = '))
        lucide = json.loads(lucide_line.split(b' = ', 1)[1].rstrip(b';'))
        self.assertEqual(len(lucide), 193)
        self.assertEqual(set(lucide[0]), {'k', 'zh', 'en', 'kw', 'el'})
        self.assertEqual((lucide[0]['k'], lucide[0]['zh'], lucide[0]['en']), ('code', '代码', 'Code'))
        for token in (b'<script', b'onload', b'javascript:', b'href'):
            self.assertNotIn(token, shared.lower())
        helper = shared[shared.index(b'export function projectLucideGlyphSource('):]
        self.assertNotIn(b'currentColor', helper)
        self.assertIn(b"stroke-width=\"2\"", helper)
        self.assertIn(b"aria-hidden=\"true\"", helper)
        self.assertIn('projectLucideGlyphSource(snapshot.projectIcon', (self.enhanced / 'hooks/band.ts').read_text('utf8'))
        self.assertIn('zuPc4DndActive(now,', (self.enhanced / 'hooks/band.ts').read_text('utf8'))
        self.assertNotIn('projectLucideGlyphSource', (self.basic / 'hooks/band.ts').read_text('utf8'))
        self.assertIn('codingPhrases(codingPack[lang]', (self.enhanced / 'hooks/metrics.ts').read_text('utf8'))
        for name in ("usage_stats.py", "token_pricing.py"):
            self.assertEqual((ROOT / name).read_bytes(), (self.enhanced / name).read_bytes())
        self.assertEqual(register.count("{ scope: 'hover', session_id: sessionId, metrics }"), 1)
        self.assertEqual(register.count("{ scope: 'hover', session_id: currentId, metrics }"), 1)
        self.assertIn("'speed'", register)
        self.assertIn("'dashboard'", register)
        self.assertIn('autoStats', register)
        self.assertNotIn("return noBackend(", register)
        for name in ("enhanced.ts", "enhanced.test.tsx"):
            self.assertEqual((self.enhanced / "hooks" / name).read_bytes(), (ROOT / "src/minimax" / name).read_bytes())
        for name in ("minimax_hover.py", "minimax_hover_card.py"):
            self.assertEqual((self.enhanced / name).read_bytes(), (ROOT / name).read_bytes())
        self.assertEqual(read(self.enhanced / "usage.mcp.json"), {
            "schemaVersion": 1, "mcpServers": {"minimax-usage": {
                "type": "stdio", "command": "python", "args": ["-B", "./minimax_mcp.py"]}}})

    def test_check_read_only_drift_and_unknown_content(self):
        self.sync()
        changed = self.basic / "hooks/state.ts"
        changed.write_bytes(b"changed")
        self.sync("--check", expected=1)
        self.assertEqual(changed.read_bytes(), b"changed")
        self.sync()
        self.assertNotEqual(changed.read_bytes(), b"changed")
        changed.write_bytes(b"changed again")
        unknown = self.enhanced / ".minimax-plugin/types"
        unknown.mkdir()
        keep = unknown / "keep.txt"
        keep.write_bytes(b"keep")
        self.sync("--check", expected=1)
        self.sync(expected=1)
        self.assertEqual(changed.read_bytes(), b"changed again")
        self.assertEqual(keep.read_bytes(), b"keep")

    def test_refuses_foreign_output_and_hardlinks(self):
        self.basic.mkdir(parents=True)
        external = self.home / "owner.txt"
        external.write_bytes(b"untouched")
        os.link(external, self.basic / "icon.png")
        result = self.sync(expected=1)
        self.assertIn(b"Not a regular file", result.stderr)
        self.assertEqual(external.read_bytes(), b"untouched")
        self.assertFalse(self.enhanced.exists())

    def test_package_stdio_queries_only_aggregate_data(self):
        self.sync()
        with closing(sqlite3.connect(str(self.database))) as connection:
            connection.execute("CREATE TABLE local_runtime_token_usage (id INTEGER PRIMARY KEY, session_id TEXT, "
                               "agent_name TEXT, ts INTEGER, model TEXT, input_tokens INTEGER, output_tokens INTEGER, "
                               "cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER, "
                               "cost_usd REAL, raw TEXT)")
            now = int(time.time() * 1000)
            connection.executemany("INSERT INTO local_runtime_token_usage VALUES (?, ?, 'main', ?, ?, 100,40,60,40,10,NULL,'private-raw')",
                                   [(1, "本地-1", now, "model-a"), (2, "another", now, "model-b")])
            connection.commit()
        def call(number, scope, session_id):
            return json.dumps({"jsonrpc": "2.0", "method": "tools/call", "id": number,
                               "params": {"name": "usage_summary", "arguments": {"scope": scope, "session_id": session_id}}},
                              ensure_ascii=False) + "\n"
        payload = (call(1, "session", "本地-1") + call(2, "models", "本地-1") + call(3, "today", "another")
                   + call(4, "session", "本地") + call(5, "quota", "本地-1"))
        server = read(self.enhanced / "usage.mcp.json")["mcpServers"]["minimax-usage"]
        child = subprocess.run([sys.executable, *server["args"]], env=self.env, cwd=self.enhanced,
                               input=payload.encode(), capture_output=True, timeout=10,
                               creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        self.assertEqual(child.returncode, 0, child.stderr)
        self.assertEqual(child.stderr, b"")
        self.assertNotIn(b"private-raw", child.stdout)
        self.assertNotIn(b"fixture-only-dont-copy", child.stdout)
        frames = [json.loads(line) for line in child.stdout.decode("utf-8").splitlines()]
        self.assertEqual([frame["id"] for frame in frames], [1, 2, 3, 4, 5])
        self.assertEqual([frame["result"]["isError"] for frame in frames], [False] * 4 + [True])
        values = [json.loads(frame["result"]["content"][0]["text"]) for frame in frames]
        self.assertEqual([value["session_id"] for value in values], ["本地-1", "本地-1", "another", "本地", "本地-1"])
        self.assertTrue(all(value["version"] == 1 and value["observed_at_ms"] >= now for value in values))
        expected = {"rows": 1, "input_tokens": 100, "output_tokens": 40, "cache_read_tokens": 60,
                    "cache_write_tokens": 40, "reasoning_tokens": 10, "cost_usd": None}
        self.assertEqual(values[0]["data"], expected)
        self.assertEqual(values[1]["data"], {"models": [{**expected, "model": "model-a"}]})
        self.assertEqual(values[2]["data"]["rows"], 2)
        self.assertEqual(values[3]["data"]["rows"], 0)
        self.assertEqual(values[4]["error"], "quota_disabled")
        self.sync("--check")


class NativeInstallTests(unittest.TestCase):
    def setUp(self):
        from scripts import build_minimax
        self.builder = build_minimax
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.dest = self.home / '.minimax' / 'plugins' / build_minimax.PLUGIN_ID
        self.dest.parent.mkdir(parents=True)
        self.out = self.home / 'dist' / build_minimax.PLUGIN_ID
        for patch in (mock.patch.object(build_minimax, 'OUTPUT', self.out), mock.patch.object(Path, 'home', return_value=self.home)):
            patch.start()
            self.addCleanup(patch.stop)
        self.expected = build_minimax.packages()['enhanced']

    def test_upgrade_is_verified_and_backed_up_and_repeatable(self):
        with self.assertRaises(ValueError):
            self.builder.build(check_only=True)
        self.assertFalse(self.out.exists())
        self.builder.build()
        self.builder.build(check_only=True)
        original = self.builder.packages()['basic']
        self.builder._write(self.dest, original)
        with self.assertRaises(ValueError):
            self.builder.install(check_only=True)
        self.assertEqual(self.builder._inventory(self.dest, original), original)
        self.builder.install()
        self.builder.install(check_only=True)
        self.builder.install()
        backups = list((self.home / '.minimax').glob('minimax-token-usage-upgrade-*/backup'))
        self.assertEqual(len(backups), 1)
        self.assertEqual(self.builder._inventory(backups[0], original), original)
        self.assertEqual(self.builder._inventory(self.dest, self.expected), self.expected)

    def test_unverified_build_and_foreign_file_are_never_installed(self):
        self.builder.build()
        (self.out / 'minimax_mcp.py').write_bytes(b'edited')
        with self.assertRaises(ValueError):
            self.builder.install()
        self.assertFalse(self.dest.exists())
        self.builder.build()
        self.builder._write(self.dest, self.builder.packages()['basic'])
        user_file = self.dest / 'personal-settings'
        user_file.write_bytes(b'untouched')
        with self.assertRaises(ValueError):
            self.builder.install()
        self.assertEqual(user_file.read_bytes(), b'untouched')

    def test_recover_previous_after_failed_swap(self):
        self.builder.build()
        original = self.builder.packages()['basic']
        self.builder._write(self.dest, original)
        verify = self.builder._verify

        def fail_new(folder, expected):
            if folder == self.dest and expected == self.expected:
                raise RuntimeError('simulated verification failure')
            return verify(folder, expected)

        with mock.patch.object(self.builder, '_verify', side_effect=fail_new), self.assertRaisesRegex(RuntimeError, 'simulated'):
            self.builder.install()
        self.assertEqual(self.builder._inventory(self.dest, original), original)


class ProjectIconBuildTests(unittest.TestCase):
    def setUp(self):
        from scripts import build_minimax
        self.builder = build_minimax
        self.registry = (ROOT / 'src/overlay/05-project-icons-registry.js').read_bytes()
        self.original_source = build_minimax._source

    def lucide_line(self):
        return next(line for line in self.registry.splitlines() if line.strip().startswith(b'var ZU_PICO_LUCIDE = '))

    def lucide_data(self):
        return json.loads(self.lucide_line().split(b' = ', 1)[1].rstrip(b';'))

    def patched(self, data):
        line = self.lucide_line()
        replacement = b'  var ZU_PICO_LUCIDE = ' + json.dumps(data, ensure_ascii=False, separators=(',', ':')).encode() + b';'
        modified = self.registry.replace(line, replacement)
        def source(relative):
            if relative == 'src/overlay/05-project-icons-registry.js':
                return modified
            return self.original_source(relative)
        return mock.patch.object(self.builder, '_source', side_effect=source)

    def test_project_icons_extracts_both_sets_and_safe_helper(self):
        output = self.builder.project_icons().decode('utf-8')
        emoji_line = next(line for line in output.splitlines() if line.startswith('export const projectIcons: string[][] = '))
        lucide_line = next(line for line in output.splitlines() if line.startswith('export const projectLucideIcons = '))
        emoji = json.loads(emoji_line.split(' = ', 1)[1].rstrip(';'))
        lucide = json.loads(lucide_line.split(' = ', 1)[1].rstrip(';'))
        self.assertEqual(len(emoji), 254)
        self.assertEqual(len(lucide), 193)
        self.assertEqual(lucide[0]['k'], 'code')
        self.assertEqual(lucide[0]['zh'], '代码')
        self.assertEqual(set(lucide[0]), {'k', 'zh', 'en', 'kw', 'el'})
        self.assertTrue(all(item['el'] for item in lucide))
        for token in ('<script', 'onload', 'javascript:', 'href'):
            self.assertNotIn(token, output.lower())
        helper = output[output.index('export function projectLucideGlyphSource('):]
        self.assertNotIn('currentColor', helper)
        self.assertIn("'current' + 'color'", helper)
        self.assertIn("aria-hidden=\"true\"", helper)
        self.assertIn("width=\"' + safeSize", helper)

    def test_invalid_lucide_registry_fails_closed(self):
        mutations = [
            lambda data: data[0]['el'][0].__setitem__('t', 'script'),
            lambda data: data[0]['el'][0].__setitem__('href', 'https://example.com'),
            lambda data: data[0]['el'][0].__setitem__('d', 'javascript:alert(1)'),
            lambda data: data[0]['el'][0].__setitem__('d', '<script>alert(1)</script>'),
            lambda data: data[0]['el'][0].__setitem__('d', float('nan')),
            lambda data: data[0]['el'][0].__setitem__('d', True),
            lambda data: data[0].__setitem__('k', 'Bad Key'),
            lambda data: data[1].__setitem__('k', data[0]['k']),
            lambda data: data[0].__setitem__('kw', [1]),
            lambda data: data[0].__setitem__('url', 'https://example.com'),
            lambda data: data.pop(),
        ]
        for mutate in mutations:
            data = self.lucide_data()
            mutate(data)
            with self.patched(data), self.assertRaises(ValueError):
                self.builder.project_icons()


if __name__ == "__main__":
    unittest.main()
