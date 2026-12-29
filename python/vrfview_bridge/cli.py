from __future__ import annotations

import argparse
import gzip
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import pyarrow as pa

from .native_cli import pack_native
from .pack import pack
from .source import ExportError


def _bundle_name(dest: Path) -> bool:
    name = dest.name.casefold().removesuffix(".gz")
    return name.endswith(".json") and name != "manifest.json"


def _conflicts(dest: Path, export: Path | None, replay: Path | None) -> bool:
    resolved = dest.resolve()
    if replay:
        return resolved == replay.resolve() or dest.exists() and replay.exists() and dest.samefile(replay)
    if not export or not export.is_dir():
        return False
    # The lexical path, resolved target and filesystem identity can differ on links or case aliases.
    for path in (Path(os.path.abspath(dest)), resolved):
        if any(parent.exists() and parent.samefile(export) for parent in path.parents):
            return True
    return dest.exists() and any(item.is_file() and dest.samefile(item) for item in export.iterdir())


def write_bundle(bundle: dict, dest: Path) -> None:
    """Serialize strictly, publishing only after gzip and JSON finish successfully."""
    if not _bundle_name(dest):
        raise ValueError("Choose a .json or .json.gz output other than manifest.json")
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent, prefix=".vrfview-") as work:
        stage = Path(work) / "bundle"
        with stage.open("wb") as raw:
            sink = (
                gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0, compresslevel=5)
                if dest.suffix.casefold() == ".gz"
                else raw
            )
            with sink:
                # Encode one series at a time to bound peak memory for dense tracks.
                sink.write(b"{")
                for i, (key, value) in enumerate(bundle.items()):
                    if i:
                        sink.write(b",")
                    sink.write(json.dumps(key).encode() + b":")
                    if isinstance(value, list):
                        sink.write(b"[")
                        for j, item in enumerate(value):
                            if j:
                                sink.write(b",")
                            sink.write(_encode(item))
                        sink.write(b"]")
                    else:
                        sink.write(_encode(value))
                sink.write(b"}\n")
        # Match native output permissions even if the ambient umask allows public files.
        stage.chmod(0o600)
        os.replace(stage, dest)


def _encode(value) -> bytes:
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode()


def _run(args: list, capture: bool = False) -> bytes:
    # Upstream messages can include identifiers or paths. Do not forward them.
    result = subprocess.run(
        args,
        stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    if result.returncode:
        command = "--version" if capture else "export"
        raise ExportError(f"vrfkit {command} exited {result.returncode}")
    return result.stdout or b""


class PublicParser(argparse.ArgumentParser):
    def error(self, message):
        super().error("invalid arguments. Use --help for source, output and privacy options")

    def reject(self, reason):
        super().error(reason)


def parser() -> PublicParser:
    cli = PublicParser(
        prog="vrfview-pack", description="Build a local tactical replay bundle.", allow_abbrev=False
    )
    source = cli.add_mutually_exclusive_group(required=True)
    source.add_argument("--export", type=Path, help="Completed vrfkit export directory")
    source.add_argument("--vrf", type=Path, help="Replay input (default: temporary checkpoint export)")
    cli.add_argument(
        "--vrfkit", "--vrfkit-bin", default="vrfkit", help="Executable for --vrf (default: vrfkit on PATH)"
    )
    cli.add_argument(
        "--native",
        choices=["cli"],
        help="Use redacted main-stream vrfkit vrfview output for --vrf (no checkpoint export or tools)",
    )
    cli.add_argument(
        "--backend",
        choices=["auto", "cli", "py"],
        help="Select native --vrf packing. auto prefers the optional vrfkit Python binding "
        "and falls back to the CLI when unavailable. --native cli alone always uses the CLI.",
    )
    cli.add_argument(
        "--tools",
        type=Path,
        default=os.environ.get("VRFKIT_TOOLS"),
        help="Trusted vrfkit tools directory for extra verified views (or VRFKIT_TOOLS)",
    )
    cli.add_argument(
        "--review",
        action="store_true",
        help="Include optional review v1 evidence from explicitly trusted tools (requires --tools or VRFKIT_TOOLS)",
    )
    cli.add_argument(
        "-o",
        "--out",
        "--output",
        type=Path,
        default=Path("replay.vrfview.json.gz"),
        help="Destination .json or .json.gz outside the export (default: replay.vrfview.json.gz)",
    )
    privacy = cli.add_mutually_exclusive_group()
    privacy.add_argument(
        "--redact", action="store_true", default=argparse.SUPPRESS, help="Anonymous labels (default)"
    )
    privacy.add_argument(
        "--no-redact", dest="redact", action="store_false", default=True, help="Expose subject IDs"
    )
    cli.add_argument("--hz", type=int, default=12, help="Movement sampling bins per second, 0 for all frames")
    return cli


def main(argv=None) -> int:
    cli = parser()
    args = cli.parse_args(argv)
    if not _bundle_name(args.out):
        cli.reject("choose a .json or .json.gz output other than manifest.json")
    if not 0 <= args.hz <= 1000:
        cli.reject("--hz must be between 0 and 1000")
    native = args.backend or args.native
    if args.review and not args.redact:
        cli.reject("--review requires redaction")
    if args.review and (native or not args.tools):
        cli.reject("--review requires a trusted --tools directory or VRFKIT_TOOLS and a Parquet export")
    if native and (args.export or args.tools or not args.redact):
        cli.reject(
            "Native packing requires --vrf and redaction without --tools or VRFKIT_TOOLS. "
            "Omit --native and --backend for --export, enrichment or private labels"
        )
    try:
        if _conflicts(args.out, args.export, args.vrf):
            cli.reject("choose an output outside the export directory and distinct from every input")
        if native:
            players, rounds, movement, kills, size = pack_native(
                args.vrf, args.out, args.vrfkit, args.hz, backend=native
            )
            print(
                f"vrfview v1 | native | {players} players | {rounds} rounds | "
                f"{movement} samples | {kills} kills | {size} bytes"
            )
            return 0
        if args.tools and not args.tools.is_dir():
            cli.reject("--tools must be a trusted vrfkit tools directory")
        pa.set_cpu_count(2)
        pa.set_io_thread_count(1)
        with tempfile.TemporaryDirectory(prefix="vrfview-") as work:
            export, version = args.export, None
            if args.vrf:
                export = Path(work) / "export"
                version_text = _run([args.vrfkit, "--version"], True).decode("ascii", "replace")
                match = re.search(r"\b(\d+\.\d+\.\d+)\b", version_text)
                version = match.group(1) if match else None
                _run([args.vrfkit, "export", args.vrf.resolve(), "--checkpoints", "--out", export])
            bundle = pack(
                export, redact=args.redact, hz=args.hz, tools=args.tools, version=version, review=args.review
            )
            for note in bundle["provenance"]["notes"]:
                print(note, file=sys.stderr)
            write_bundle(bundle, args.out)
        counts = bundle["provenance"]["counts"]
        print(
            f"vrfview v1 | {len(bundle['players'])} players | {len(bundle['rounds'])} rounds | "
            f"{counts['movement']} samples | {counts['kill']} kills | {args.out.stat().st_size} bytes"
        )
        return 0
    except (
        OSError,
        ValueError,
        TypeError,
        LookupError,
        AttributeError,
        RuntimeError,
        OverflowError,
        pa.ArrowException,
    ) as error:
        detail = str(error) if isinstance(error, ExportError) else type(error).__name__
        print(
            f"Cannot pack replay ({detail}). Check source tables, tool paths and output permissions.",
            file=sys.stderr,
        )
        return 2
