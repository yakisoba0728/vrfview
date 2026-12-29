import unittest
from pathlib import Path

from scripts.audit import inspect


class RuntimeSourceTests(unittest.TestCase):
    def test_request_ownership(self):
        code = b"const data = await fetch(url)"
        for path in ("src/reader.ts", "src/assets.ts", "src/wasm-drop/module.ts"):
            self.assertEqual(inspect(Path(path), code), [])
        for path in ("src/main.ts", "web/reader.ts", "src/nested/assets.ts", "src/board.ts"):
            self.assertEqual(inspect(Path(path), code), ["unexpected runtime fetch"])

    def test_fetch_modules_still_require_recognized_origins(self):
        for path in ("src/reader.ts", "src/assets.ts", "src/wasm-drop/module.ts"):
            issues = inspect(Path(path), b"fetch('https://example.invalid/replay')")
            self.assertEqual(issues, ["unexpected runtime origin"])

    def test_decoder_and_import_workers_have_no_external_origins(self):
        for name in ("src/reader.ts", "src/wasm-drop/module.ts", "src/import-worker.ts"):
            self.assertEqual(
                inspect(Path(name), b"'https://valorant-api.com'"), ["unexpected runtime origin"]
            )

    def test_generated_package_is_excluded_even_when_files_are_tiny(self):
        for name in ("package.tgz", "binary.wasm", "vrfkit_wasm.js", "vrfkit_wasm_bg.wasm.d.ts"):
            self.assertEqual(inspect(Path(name), b"x"), ["replay, media or local data file"])
