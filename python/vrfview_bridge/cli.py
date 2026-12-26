"""CLI and transactional output. Only the explicitly selected tools read raw input."""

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

from .pack import pack


def write_bundle(bundle: dict, dest: Path) -> None:
    """Serialize strictly, publishing only after gzip and JSON finish successfully."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent, prefix=".vrfview-") as work:
        stage = Path(work) / "bundle"
        with stage.open("wb") as raw:
            sink = (
                gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0, compresslevel=5)
                if dest.name.endswith(".gz")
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
        raise ValueError(f"vrfkit {args[1]} exited {result.returncode}")
    return result.stdout or b""


def parser() -> argparse.ArgumentParser:
    cli = argparse.ArgumentParser(prog="vrfview-pack", description="Build a local tactical replay bundle.")
    source = cli.add_mutually_exclusive_group(required=True)
    source.add_argument("--export", type=Path, help="Completed vrfkit export directory")
    source.add_argument("--vrf", type=Path, help="Replay to export in a temporary directory")
    cli.add_argument("--vrfkit", default="vrfkit", help="Executable for --vrf (default: vrfkit on PATH)")
    cli.add_argument(
        "--tools",
        type=Path,
        default=os.environ.get("VRFKIT_TOOLS"),
        help="Trusted vrfkit tools directory for extra verified views (or VRFKIT_TOOLS)",
    )
    cli.add_argument(
        "-o",
        "--out",
        "--output",
        type=Path,
        default=Path("replay.vrfview.json.gz"),
        help="Destination .json or .json.gz (default: replay.vrfview.json.gz)",
    )
    cli.add_argument(
        "--redact",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Anonymous labels (default). --no-redact exposes subject IDs.",
    )
    cli.add_argument("--hz", type=int, default=12, help="Movement sampling bins per second, 0 for all frames")
    return cli


def main(argv=None) -> int:
    cli = parser()
    args = cli.parse_args(argv)
    if not args.out.name.endswith((".json", ".json.gz")) or args.out.name == "manifest.json":
        cli.error("choose a .json or .json.gz output other than manifest.json")
    if args.vrf and args.vrf.resolve() == args.out.resolve():
        cli.error("input and output must differ")
    if not 0 <= args.hz <= 1000:
        cli.error("--hz must be between 0 and 1000")
    if args.tools and not args.tools.is_dir():
        cli.error("--tools must be a trusted vrfkit tools directory")
    pa.set_cpu_count(2)
    pa.set_io_thread_count(1)
    try:
        with tempfile.TemporaryDirectory(prefix="vrfview-") as work:
            export, version = args.export, None
            if args.vrf:
                export = Path(work) / "export"
                version_text = _run([args.vrfkit, "--version"], True).decode("ascii", "replace")
                match = re.search(r"\b(\d+\.\d+\.\d+)\b", version_text)
                version = match.group(1) if match else None
                _run([args.vrfkit, "export", args.vrf.resolve(), "--checkpoints", "--out", export])
            bundle = pack(export, redact=args.redact, hz=args.hz, tools=args.tools, version=version)
            write_bundle(bundle, args.out)
        counts = bundle["provenance"]["counts"]
        print(
            f"vrfview v1 · {len(bundle['players'])} players · {len(bundle['rounds'])} rounds · "
            f"{counts['movement']} samples · {counts['kill']} kills · {args.out.stat().st_size} bytes"
        )
        for note in bundle["provenance"]["notes"]:
            print(note, file=sys.stderr)
        return 0
    except (OSError, ValueError, TypeError, KeyError, OverflowError, pa.ArrowException) as error:
        # Only our own short diagnostics are public. Arrow, OS and JSON errors can quote input.
        detail = (
            str(error)
            if type(error) is ValueError and str(error).startswith(("vrfkit ", "Export "))
            else type(error).__name__
        )
        print(
            f"Cannot pack replay ({detail}). Check source tables, tool paths and output permissions.",
            file=sys.stderr,
        )
        return 2
