import gzip
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from vrfview_bridge import native_cli
from vrfview_bridge.cli import main

# Replay and program arguments never go into a shell. A synthetic input
# supplies the exact bytes our test executable should write to stdout.
STUB = """
import os, sys
from pathlib import Path
args = sys.argv[1:]
print("private-canary", file=sys.stderr)
if args[:3] != ["vrfview", "--sample-hz", os.environ["TEST_RATE"]]:
    sys.exit(11)
if args[3:-1] != (["--gzip", "--"] if os.environ["TEST_GZIP"] == "1" else ["--"]):
    sys.exit(12)
assert Path(args[-1]).is_absolute()
sys.stdout.buffer.write(Path(args[-1]).read_bytes())
sys.exit(int(os.environ["TEST_EXIT"]))
"""


def document(hz=12):
    return {
        "format": "vrfview",
        "version": 1,
        "map": {"name": "Unknown map"},
        "players": [{"id": 1, "label": "Player 1", "agent": "Sarge", "team": "Blue"}],
        "rounds": [{"number": 1, "start": 0, "end": 100}],
        "tracks": [{"p": 1, "samples": [0, 1, 2, 3, 4, 5]}],
        "states": [{"p": 1, "t": 1, "hp": 100}],
        "events": [{"kind": "kill", "t": 2}],
        "provenance": {
            "redacted": True,
            "sampleHz": hz,
            "source": "vrfkit",
            "projection": "native",
            "build": "++Ares-Core+release-13.11",
            "vrfkitVersion": "0.9.0",
            "notes": [],
            "manifest": {},
            "counts": {"movement": 1, "kill": 1},
            "layers": {"movement": "present", "ground": "unavailable"},
            "diagnostics": {},
        },
    }


def encoded(hz=12):
    return json.dumps(document(hz), indent=2).encode() + b"\r\n"


class NativeCliTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.source = self.root / "-private-canary input"
        self.source.write_bytes(encoded())
        self.dest = self.root / "result.json"
        self.dest.write_bytes(b"previous")
        self.program = self.root / "vrfkit"
        self.program.write_text(f"#!{sys.executable}\n" + STUB, encoding="utf-8")
        self.program.chmod(0o700)
        env = patch.dict(os.environ, TEST_RATE="12", TEST_GZIP="0", TEST_EXIT="0")
        env.start()
        self.addCleanup(env.stop)
        os.environ.pop("VRFKIT_TOOLS", None)
        os.environ["PATH"] = str(self.root) + os.pathsep + os.environ.get("PATH", "")
        if os.name == "nt":
            # Windows needs an interpreter for a script without an executable suffix.
            launch = subprocess.Popen
            for mock in (
                patch.object(native_cli.shutil, "which", return_value=str(self.program)),
                patch.object(
                    subprocess, "Popen", lambda command, **kw: launch([sys.executable, *command], **kw)
                ),
            ):
                mock.start()
                self.addCleanup(mock.stop)

    def invoke(self, *extra, dest=None, reject=False):
        dest = dest or self.dest
        args = ["--native", "cli", "--vrf", str(self.source), "-o", str(dest), *map(str, extra)]
        out, err = io.StringIO(), io.StringIO()
        with (
            redirect_stdout(out),
            redirect_stderr(err),
            patch("vrfview_bridge.cli.pack", side_effect=AssertionError("checkpoint fallback")),
            patch("vrfview_bridge.cli._run", side_effect=AssertionError("checkpoint export")),
        ):
            if reject:
                with self.assertRaises(SystemExit) as raised:
                    main(args)
                code = raised.exception.code
            else:
                code = main(args)
        self.assertNotIn("private-canary", out.getvalue() + err.getvalue())
        self.assertNotIn(str(self.root), out.getvalue() + err.getvalue())
        self.assertEqual(list(self.root.glob(".vrfview-*")), [])
        if code:
            self.assertEqual(code, 2)
            self.assertEqual(out.getvalue(), "")
            self.assertEqual(self.dest.read_bytes(), b"previous")
        else:
            self.assertIn("1 samples | 1 kills", out.getvalue())
            self.assertEqual(err.getvalue(), "")
        return code

    def test_plain_gzip_explicit_binary_and_path_discovery(self):
        for hz in (12, 0, 1000):
            os.environ["TEST_RATE"] = str(hz)
            for compress in (False, True):
                os.environ["TEST_GZIP"] = str(int(compress))
                data = encoded(hz)
                target = self.dest
                if compress:
                    data = gzip.compress(data, mtime=0)
                    target = self.root / "nested" / "bundle.JSON.GZ"
                self.source.write_bytes(data)
                flags = [] if hz == 12 else ["--hz", hz, "--vrfkit-bin", self.program]
                self.assertEqual(self.invoke("--redact", *flags, dest=target), 0)
                self.assertEqual(target.read_bytes(), data)

    def test_optional_binding_and_cli_publish_identical_bytes(self):
        binding = Mock()
        with patch.dict(sys.modules, vrfkit=binding):
            for compressed in (False, True):
                data = gzip.compress(encoded(), mtime=0) if compressed else encoded()
                os.environ["TEST_GZIP"] = str(int(compressed))
                self.source.write_bytes(data)
                binding.to_vrfview_bytes.return_value = data
                dest = self.root / ("pack.json.gz" if compressed else "pack.json")
                for backend in ("cli", "py", "auto"):
                    binding.reset_mock()
                    self.assertEqual(self.invoke("--backend", backend, dest=dest), 0)
                    self.assertEqual(dest.read_bytes(), data)
                    if backend == "cli":
                        binding.to_vrfview_bytes.assert_not_called()
                    else:
                        binding.to_vrfview_bytes.assert_called_once_with(
                            self.source.resolve(), sample_hz=12, gzip=compressed
                        )

    def test_backend_implies_native_without_cli_or_export(self):
        binding = Mock()
        binding.to_vrfview_bytes.return_value = encoded(0)
        with (
            patch.dict(sys.modules, vrfkit=binding),
            patch.object(native_cli.shutil, "which", return_value=None),
            patch.object(subprocess, "Popen", side_effect=AssertionError("unexpected execution")),
            redirect_stdout(io.StringIO()),
        ):
            self.assertEqual(
                main(["--backend", "py", "--vrf", str(self.source), "--hz", "0", "-o", str(self.dest)]), 0
            )
        binding.to_vrfview_bytes.assert_called_once_with(self.source.resolve(), sample_hz=0, gzip=False)
        self.assertEqual(self.dest.read_bytes(), encoded(0))

    def test_auto_falls_back_only_when_binding_unavailable(self):
        for module in (None, object()):
            with patch.dict(sys.modules, vrfkit=module):
                self.assertEqual(self.invoke("--backend", "py"), 2)
                self.assertEqual(self.invoke("--backend", "auto", dest=self.root / "other.json"), 0)
        binding = Mock()
        with (
            patch.dict(sys.modules, vrfkit=binding),
            patch.object(subprocess, "Popen", side_effect=AssertionError("unexpected retry")),
        ):
            for failure in (
                RuntimeError("private-canary"),
                b"private-canary",
                encoded().replace(b"Player 1", b"private-canary"),
                bytearray(encoded()),
            ):
                binding.to_vrfview_bytes.side_effect = [failure]
                self.assertEqual(self.invoke("--backend", "auto"), 2)
            binding.to_vrfview_bytes.side_effect = [encoded()]
            with patch.object(native_cli, "MAX_ENCODED", len(encoded()) - 1):
                self.assertEqual(self.invoke("--backend", "py"), 2)
            for flags in (("--review",), ("--tools", self.root), ("--no-redact",)):
                self.assertEqual(self.invoke("--backend", "py", *flags, reject=True), 2)

    def test_child_failure_and_failed_replace_do_not_publish_or_retry(self):
        os.environ["TEST_EXIT"] = "9"
        self.assertEqual(self.invoke("--vrfkit", self.program), 2)
        os.environ["TEST_EXIT"] = "0"
        with patch.object(native_cli.os, "replace", side_effect=PermissionError("private-canary")):
            self.assertEqual(self.invoke(), 2)
        with patch.object(native_cli.shutil, "which", return_value=None):
            self.assertEqual(self.invoke(), 2)
        self.source.unlink()
        self.assertEqual(self.invoke(), 2)

    def test_incompatible_flags_rejected_before_invocation(self):
        with patch.object(subprocess, "Popen", side_effect=AssertionError("unexpected execution")):
            for flags in (("--tools", self.root), ("--no-redact",), ("--hz", -1), ("--hz", 1001)):
                self.assertEqual(self.invoke(*flags, reject=True), 2)
            for name in ("Manifest.JSON", "MANIFEST.JSON.GZ", "output.gz"):
                self.assertEqual(self.invoke(dest=self.root / name, reject=True), 2)
            with patch.dict(os.environ, VRFKIT_TOOLS=str(self.root)):
                self.assertEqual(self.invoke(reject=True), 2)
            with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                main(["--native", "cli", "--export", str(self.root), "-o", str(self.dest)])
            self.assertEqual(self.dest.read_bytes(), b"previous")

    def test_aliases_and_late_symlink_swaps(self):
        source = self.root / "INPUT.JSON"
        self.source.rename(source)
        self.source = source
        self.assertEqual(self.invoke(dest=source, reject=True), 2)
        alias = self.root / "alias.json"
        alias.hardlink_to(source)
        self.assertEqual(self.invoke(dest=alias, reject=True), 2)
        case = self.root / "input.json"
        self.assertEqual(self.invoke(dest=case, reject=case.exists()), 2)
        self.assertEqual(source.read_bytes(), encoded())
        if os.name != "nt":
            link = self.root / "link.json"
            link.symlink_to(self.dest)
            self.assertEqual(self.invoke(dest=link), 2)
            link.unlink()
            link.symlink_to(self.root / "missing")
            self.assertEqual(self.invoke(dest=link), 2)
            link.unlink()
            validate = native_cli._validate

            def changed(*args):
                link.symlink_to(source)
                return validate(*args)

            with patch.object(native_cli, "_validate", changed):
                self.assertEqual(self.invoke(dest=link), 2)
            self.assertTrue(link.is_symlink())
            self.assertEqual(source.read_bytes(), encoded())

    def test_gzip_requires_one_anonymous_complete_member(self):
        os.environ["TEST_GZIP"] = "1"
        target = self.root / "bundle.json.gz"
        target.write_bytes(b"old")
        data = gzip.compress(encoded(), mtime=0)
        named = io.BytesIO()
        with gzip.GzipFile(filename="private-canary", fileobj=named, mode="wb", mtime=0) as stream:
            stream.write(encoded())
        for bad in (
            data[:-1],
            data[:-8] + bytes(8),
            data + b"garbage",
            data + b"\x00",
            data + gzip.compress(b""),
            named.getvalue(),
            encoded(),
            gzip.compress(b"invalid"),
            b"",
        ):
            self.source.write_bytes(bad)
            self.assertEqual(self.invoke(dest=target), 2)
            self.assertEqual(target.read_bytes(), b"old")

    def test_plain_and_compressed_limits(self):
        with patch.object(native_cli, "MAX_ENCODED", len(encoded()) - 1):
            self.assertEqual(self.invoke(), 2)
        with patch.object(native_cli, "MAX_DECODED", len(encoded()) - 1):
            self.assertEqual(self.invoke(), 2)
            os.environ["TEST_GZIP"] = "1"
            self.source.write_bytes(gzip.compress(encoded() + b" " * 100000))
            target = self.root / "result.json.gz"
            self.assertEqual(self.invoke(dest=target), 2)
            self.assertFalse(target.exists())

    def test_single_utf8_document_and_strict_types(self):
        data = encoded()
        for bad in (
            b"",
            b"null",
            b"[]",
            data + data,
            data + b"\xff",
            gzip.compress(data),
            data.replace(b'"version": 1', b'"version": 2, "version": 1'),
            data.replace(b'"hp": 100', b'"hp": NaN'),
            data.replace(b'"hp": 100', b'"hp": 1e999'),
        ):
            self.source.write_bytes(bad)
            self.assertEqual(self.invoke(), 2)

    def test_parked_motion_is_an_anonymous_integer_diagnostic(self):
        doc = document()
        for value in (-1, True, "private-canary", 2):
            doc["provenance"]["diagnostics"]["parked"] = value
            self.source.write_bytes(json.dumps(doc).encode())
            self.assertEqual(self.invoke(), 0 if value == 2 and type(value) is int else 2)

    def test_current_native_policy_counters_and_round_codes(self):
        policy = json.loads(
            (Path(__file__).resolve().parents[2] / "scripts/browser-policy.json").read_bytes()
        )
        doc = document()
        diagnostics = doc["provenance"]["diagnostics"]
        diagnostics.update(dict.fromkeys(policy["keys"]["diagnostics"], 1))
        for result in policy["results"]:
            doc["rounds"][0]["result"] = result
            self.source.write_bytes(json.dumps(doc).encode())
            self.assertEqual(self.invoke(), 0, result)

    def test_lifecycle_diagnostics_require_anonymous_nonnegative_integer_counts(self):
        doc = document()
        for invalid in (-1, True, "private-canary"):
            doc["provenance"]["diagnostics"]["actor_closed"] = invalid
            self.source.write_bytes(json.dumps(doc).encode())
            self.assertEqual(self.invoke(), 2)

    def test_rejects_private_or_inconsistent_documents(self):
        for path, value in (
            ("version", True),
            ("version", 1.0),
            ("version", 2),
            ("format", "other"),
            ("provenance.redacted", False),
            ("provenance.redacted", 1),
            ("provenance.projection", "parquet"),
            ("provenance.source", "synthetic"),
            ("provenance.sampleHz", 11),
            ("provenance.sampleHz", 12.0),
            ("provenance.counts.kill", -1),
            ("provenance.counts.movement", 2),
            ("provenance.diagnostics.private-canary", 1),
            ("provenance.notes", [str(self.source)]),
            ("provenance.manifest.path", str(self.dest)),
            ("provenance.build", "private-canary"),
            ("map.url", str(self.source)),
            ("players.0.label", "private-canary"),
            ("players.0.agent", "private-canary"),
            ("players.0.subject", "private-canary"),
            ("rounds.0.end", 0),
            ("rounds.0.result", "private-canary"),
            ("tracks.0.samples", [0]),
            ("states.0.p", 3),
            ("events.0.weapon", "private-canary"),
            ("events.0.at", [1, 2, "private-canary"]),
            ("events", None),
            ("states", {}),
            ("rounds", []),
            ("players", []),
            ("tracks", []),
        ):
            doc = document()
            obj = doc
            *fields, name = path.split(".")
            for field in fields:
                obj = obj[int(field)] if isinstance(obj, list) else obj[field]
            obj[name] = value
            self.source.write_bytes(json.dumps(doc).encode())
            self.assertEqual(self.invoke(), 2, path)
