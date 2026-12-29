"""Fail CI if replay evidence, local paths or third-party media enter the source tree."""

from __future__ import annotations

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
# Artwork, same-origin JSON downloads and the fixed optional decoder have separate owners.
FETCH_SOURCES = {"src/assets.ts", "src/reader.ts", "src/wasm-drop/module.ts"}
LINK = re.compile(r"https?://[a-z0-9.-]+(?::\d+)?", re.IGNORECASE)


def inspect(path: Path, data: bytes) -> list[str]:
    if path.suffix.lower() in DISALLOWED or path.name in {"manifest.json", ".env"} | DECODER_OUTPUTS:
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
    failures = 0
    for i, name in enumerate(filter(bool, files), start=1):
        path = ROOT / name
        issues = ["symlink"] if path.is_symlink() else inspect(Path(name), path.read_bytes())
        if issues:
            # Keep the path and matching text out of public CI logs.
            print(f"File {i} in git ls-files failed the source audit ({', '.join(issues)})", file=sys.stderr)
            failures += 1
    print(f"Audited {len(files) - 1} tracked files. Flagged {failures}.")
    return int(bool(failures))


if __name__ == "__main__":
    raise SystemExit(main())
