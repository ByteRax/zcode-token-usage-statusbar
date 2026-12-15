import importlib.util
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("build_theme_test", ROOT / "scripts/build_theme.py")
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)


class ThemeBuildTest(unittest.TestCase):
    def test_build_creates_and_repairs_drift_and_check_detects_it(self):
        with tempfile.TemporaryDirectory(prefix="theme-build-") as tmp:
            root = Path(tmp)
            for source, _ in build.SOURCES.values():
                path = root / source
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("source\n", encoding="utf-8")
            self.assertEqual(build.main([], root), 0)
            self.assertEqual(build.main(["--check"], root), 0)
            (root / "theme-contract.cjs").write_text("stale", encoding="utf-8")
            self.assertEqual(build.main(["--check"], root), 1)
            self.assertEqual(build.main([], root), 0)
            self.assertEqual(build.main(["--check"], root), 0)


if __name__ == "__main__":
    unittest.main()
