"""Fail CI if replay evidence, local paths or third-party media enter the source tree."""

from __future__ import annotations

import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DISALLOWED = {
    ".vrf",
    ".gz",
    ".zip",
    ".parquet",
    ".ndjson",
    ".jsonl",
    ".ico",
    ".bmp",
    ".jpg",
    ".jpeg",
    ".webp",
    ".avif",
    ".svg",
    ".png",
    ".gif",
    ".mp4",
    ".mp3",
    ".wav",
    ".wasm",
    ".tgz",
    ".woff",
    ".woff2",
}
CHECKS = {
    "identifier": re.compile(
        r"(?i)(?<![a-f0-9])(?:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|[a-f0-9]{32})(?![a-f0-9])"
    ),
    "home path": re.compile(r"(?i)(?:/(?:home|users)/|[a-z]:[\\/]users[\\/])[^/\\\s]+[/\\]"),
    "inline binary": re.compile(r"(?i)data:[a-z]+/[a-z0-9.+-]+;base64,[A-Za-z0-9+/]{24}"),
    "private roster": re.compile(
        r'(?i)"(?:subject|account_id|puuid|match_id|matchId)"\s*:\s*"[a-z0-9_-]{24,}"'
    ),
}
ORIGINS = {
    "src/assets.ts": {"https://valorant-api.com"},
    "src/catalog.ts": {"https://media.valorant-api.com"},
    "web/index.html": {
        "https://valorant-api.com",
        "https://media.valorant-api.com",
        "https://www.riotgames.com",
    },
}
DECODER_OUTPUTS = {"vrfkit_wasm.js", "vrfkit_wasm.d.ts", "vrfkit_wasm_bg.wasm.d.ts"}
DECODER = Path("vendor/vrfkit-wasm")
# Artwork, same-origin JSON downloads and the fixed local decoder have separate owners.
FETCH_SOURCES = {"src/assets.ts", "src/reader.ts", "src/wasm-drop/module.ts"}
LINK = re.compile(r"https?://[a-z0-9.-]+(?::\d+)?", re.IGNORECASE)


def inspect(path: Path, data: bytes, digest: str | None = None) -> list[str]:
    # Only the exact, verified binary and generated bindings are exceptions.
    if digest is not None and digest != hashlib.sha256(data).hexdigest():
        return ["decoder file changed after verification"]
    pinned = path.parent == DECODER and digest is not None
    if pinned and path.name == "vrfkit_wasm_bg.wasm":
        # The release verifier already scanned the binary for paths and identifiers.
        # Its public format constant and schema field hashes resemble private identifiers.
        return []
    if (
        path.suffix.lower() in DISALLOWED
        or path.name in {"manifest.json", ".env"}
        or (path.name in DECODER_OUTPUTS and not pinned)
    ):
        return ["replay, media or local data file"]
    if path.name.endswith(".vrfview.json") or len(data) > 1_000_000 or b"\0" in data:
        return ["bundle, large file or binary"]
    try:
        text = data.decode("utf-8")
    except UnicodeError:
        return ["non-text file"]
    findings = [label for label, pattern in CHECKS.items() if pattern.search(text)]
    if path.parts[0] in {"src", "web"}:
        if set(LINK.findall(text)) - ORIGINS.get(path.as_posix(), set()):
            findings.append("unexpected runtime origin")
        if path.as_posix() not in FETCH_SOURCES and re.search(r"\bfetch\s*\(", text):
            findings.append("unexpected runtime fetch")
    return findings


def main() -> int:
    files = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT).decode().split("\0")
    try:
        # Always audit the checked-in package, even for an explicitly disabled or overridden build.
        manifest = subprocess.check_output(
            ["node", "scripts/decoder.mjs"], cwd=ROOT, stderr=subprocess.DEVNULL
        )
        pins = {DECODER / name: entry["sha256"] for name, entry in json.loads(manifest)["files"].items()}
        pins[DECODER / "build.json"] = hashlib.sha256(manifest).hexdigest()
        if {Path(name) for name in files if Path(name).is_relative_to(DECODER)} != pins.keys():
            raise ValueError
    except (OSError, subprocess.CalledProcessError, ValueError, KeyError):
        print("Bundled decoder failed verification or differs from the tracked inventory.", file=sys.stderr)
        return 1
    failures = 0
    for i, name in enumerate(map(Path, filter(bool, files)), start=1):
        path = ROOT / name
        issues = ["symlink"] if path.is_symlink() else inspect(name, path.read_bytes(), pins.get(name))
        if issues:
            # Keep the path and matching text out of public CI logs.
            print(f"File {i} in git ls-files failed the source audit ({', '.join(issues)})", file=sys.stderr)
            failures += 1
    print(f"Audited {len(files) - 1} tracked files. Flagged {failures}.")
    return int(bool(failures))


if __name__ == "__main__":
    raise SystemExit(main())
