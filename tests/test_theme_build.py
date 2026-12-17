import importlib.util
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("build_theme_test", ROOT / "scripts/build_theme.py")
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)


class ThemeBuildTest(unittest.TestCase):
    def test_sources_map_the_contract_to_its_own_module(self):
        self.assertEqual(build.SOURCES["theme-contract.cjs"], ("src/theme-contract.cjs", b""))
        for source, _ in build.SOURCES.values():
            self.assertFalse(source.startswith("src/overlay/"),
                             "the overlay config fragment no longer feeds the main-process contract")
        self.assertEqual(
            set(build.SOURCES),
            {"domain-theme.cjs", "theme-contract.cjs", "theme-json.cjs", "theme-store.cjs", "theme-store-worker.py"})

    def test_build_creates_and_repairs_drift_and_check_detects_it(self):
        with tempfile.TemporaryDirectory(prefix="theme-build-") as tmp:
            root = Path(tmp)
            for source, _ in build.SOURCES.values():
                path = root / source
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("source\n", encoding="utf-8")
            self.assertEqual(build.main([], root), 0)
            self.assertEqual(build.main(["--check"], root), 0)
            for name in build.SOURCES:
                self.assertEqual((root / name).read_text(encoding="utf-8"), "source\n")
            (root / "theme-contract.cjs").write_text("stale", encoding="utf-8")
            self.assertEqual(build.main(["--check"], root), 1)
            self.assertEqual(build.main([], root), 0)
            self.assertEqual(build.main(["--check"], root), 0)


if __name__ == "__main__":
    unittest.main()
