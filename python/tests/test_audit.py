"""The two permitted request locations are specific viewer modules."""

import unittest
from pathlib import Path

from scripts.audit import inspect


class RuntimeSourceTests(unittest.TestCase):
    def test_request_ownership(self):
        code = b"const data = await fetch(url)"
        for path in ("src/reader.ts", "src/assets.ts"):
            self.assertEqual(inspect(Path(path), code), [])
        for path in ("src/main.ts", "web/reader.ts", "src/nested/assets.ts", "src/board.ts"):
            self.assertEqual(inspect(Path(path), code), ["unexpected runtime fetch"])

    def test_fetch_modules_still_require_recognized_origins(self):
        for path in ("src/reader.ts", "src/assets.ts"):
            issues = inspect(Path(path), b"fetch('https://example.invalid/replay')")
            self.assertEqual(issues, ["unexpected runtime origin"])
