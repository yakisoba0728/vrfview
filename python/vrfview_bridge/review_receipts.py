"""Read optional evidence inside the trusted-tool scratch scope. Never copy tool text into a bundle."""

from __future__ import annotations

import ast
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from .source import timestamp

MAX_ROWS = 65_536
MAX_SAMPLES = 262_144
MAX_PIECE = 8_192
MAX_BYTES = 128 * 1024 * 1024
INPUTS = ("manifest.json", "actors.parquet", "fields.parquet", "events.parquet", "net_guids.parquet")
STREAMS = ("writes", "balances", "uses", "spans", "snapshots")
APIS = {
    "item_custody": "extract_item_custody.py",
    "ultimate_evidence": "ultimate_evidence.py",
    "ability_lineage": "ability_lineage.py",
    "effect_phases": "extract_effect_phases.py",
    "combat_evidence": "combat_evidence.py",
    "last_seen": "last_seen.py",
    "projectile_contacts": "projectile_contacts.py",
}
FAILURES = (
    ValueError,
    OSError,
    TypeError,
    LookupError,
    AttributeError,
    OverflowError,
    RecursionError,
    SyntaxError,
)


def require(condition):
    if not condition:
        raise ValueError("Invalid review receipt")


def integer(value, maximum=2**53 - 1):
    require(timestamp(value) and value <= maximum)
    return value


def rows(value, limit=MAX_ROWS):
    require(type(value) is list and len(value) <= limit and all(type(row) is dict for row in value))
    return value


def digest(path):
    require(path.is_file() and not path.is_symlink())
    checksum = hashlib.sha256()
    with path.open("rb") as file:
        for block in iter(lambda: file.read(1024 * 1024), b""):
            checksum.update(block)
    return checksum.hexdigest()


def inputs(root):
    return {name: digest(root / name) for name in INPUTS if (root / name).is_file()}


def _main_only(root, work, before):
    """Give spatial producers only the verified main tables, never saved snapshots."""
    main = Path(work) / "main"
    main.mkdir()
    for name in INPUTS:
        shutil.copyfile(root / name, main / name)
    require(inputs(main) == before)
    return main


def _imports(content):
    names = set()
    for node in ast.walk(ast.parse(content)):
        if isinstance(node, ast.Import):
            names.update(module.name for module in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            names.add(node.module)
    return tuple(sorted(name + ".py" for name in names if name.isidentifier()))


def sources(script, cache=None):
    """Resolve imports from the trusted directory only, without importing any code into the packer."""
    root, pending, result = script.parent, [script], {}
    while pending:
        path = pending.pop()
        if path.name in result:
            continue
        require(len(result) < 512 and path.stat().st_size <= 4 * 1024 * 1024)
        require(path.is_file() and not path.is_symlink())
        content = path.read_bytes()
        checksum = result[path.name] = hashlib.sha256(content).hexdigest()
        # Shared dependencies are large. Re-hash each time but parse identical bytes
        # only once per pack. Resolve candidates afresh so new imports are detected.
        if cache is None:
            imports = _imports(content)
        else:
            if checksum not in cache:
                cache[checksum] = _imports(content)
            imports = cache[checksum]
        pending.extend(root / name for name in imports if (root / name).is_file())
    return result


def _mapping(pairs):
    value = dict(pairs)
    require(len(value) == len(pairs))
    return value


def document(file):
    require(file.is_file() and not file.is_symlink() and file.stat().st_size <= MAX_BYTES)
    data = json.loads(file.read_bytes(), object_pairs_hook=_mapping)
    require(type(data) is dict and integer(data["schema_version"]) == 1)
    return data


def _streams(path, names, counts):
    total = 0
    data = {}
    for name in names:
        stream = path / (name + ".ndjson")
        total += stream.stat().st_size
        require(total <= MAX_BYTES)
        size = integer(counts[name], MAX_SAMPLES)
        records = []
        with stream.open(encoding="utf-8") as handle:
            for line in handle:
                require(len(records) < size and len(line) <= 1024 * 1024)
                record = json.loads(line, object_pairs_hook=_mapping)
                require(type(record) is dict)
                records.append(record)
        require(size == len(records))
        data[name] = records
    return data


def _balance(path, build, before, trusted):
    receipt = document(path / "receipt.json")
    require(receipt["replay_build"] == build and receipt["with_checkpoints"] is False)
    require(receipt["input_sha256_before"] == before == receipt["input_sha256_after"])
    require(receipt["source_sha256"] == trusted)
    files = [name + ".ndjson" for name in STREAMS]
    require(receipt["output_sha256"] == {file: digest(path / file) for file in files})
    data = _streams(path, STREAMS, receipt["counts"])
    require(not data.pop("snapshots"))
    data.pop("spans")
    data["counts"] = receipt["counts"]
    return data, len(data["balances"]) + len(data["uses"])


def _match(path, before, trusted):
    data = document(path)
    receipt = data["provenance"]
    require(receipt["input_sha256"] == before and receipt["source_sha256"] == trusted)
    keys = ("gun_requests", "round_results", "completion", "voting")
    # Reject individual malformed sections during projection, not unrelated match observations.
    result = {key: data.get(key) for key in keys}
    require(any(v is not None for v in result.values()))
    size = sum(
        len(v)
        for v in (
            result["round_results"],
            (result["gun_requests"] or {}).get("calls") if isinstance(result["gun_requests"], dict) else None,
        )
        if isinstance(v, list)
    )
    return result, size


def _walls(path):
    data = document(path)
    counts = data["counts"]
    require(data["with_directions"] is False)
    points, rejected = rows(data["points"], MAX_SAMPLES), rows(data["rejected"], MAX_SAMPLES)
    require(integer(counts["transform_triple"]) == len(points))
    require(integer(counts["rejected"]) == len(rejected))
    require(integer(counts["candidates"]) == len(points) + len(rejected))
    return data, len(points)


def _typed(path, name):
    data = document(path)
    require(data["producer"] == name)
    if name == "projectile_contacts":
        # The two families have independent shape and budget checks in projection.
        return data, sum(
            len(value) for value in (data.get("receipts"), data.get("motion")) if type(value) is list
        )
    integer(data["unmatched"])
    integer(data["refused"])
    if name == "item_custody" and data["receipts"] is None:
        return data, len(rows(data["releases"]))
    count = len(rows(data["receipts"]))
    if name == "item_custody":
        count += len(rows(data["releases"]))
    return data, count


class ReviewReports:
    """Bracket all inputs, and use the producer's input, source and stream hashes where supplied."""

    def __init__(self, root: Path, tools: Path, provenance: dict):
        self.root, self.tools = root, tools
        self.build = provenance.get("build")
        self.status = provenance["extractors"]
        self.data = {}
        try:
            self.before = inputs(root)
        except FAILURES:
            self.before = {}

    def spike(self, destination):
        # The existing v1 extractor already emits clock receipts. Do not run it twice.
        try:
            data = document(destination)
            require(self.build and data["build"] == self.build)
            keys = (
                "end_time_ms",
                "end_packet_id",
                "bomb_net_guid",
                "outcome",
                "clock",
                "round_number",
                "planter_net_guid",
                "bomb_planter_net_guid",
                "credited_body_net_guid",
                "site",
            )
            self.data["spike_interactions"] = {
                "plants": [
                    {key: attempt.get(key) for key in keys} for attempt in rows(data["plant_attempts"])
                ],
                "counts": data["counts"],
            }
        except FAILURES:
            self.data["clock_invalid"] = True

    def run(self, env):
        cache = {}
        for name in ("wall_paths", "match_observations", "ultimate_balance", *APIS):
            script = self.tools / APIS.get(name, f"extract_{name}.py")
            # Reserved until a trusted producer supplies declared adjacent observations.
            if name == "last_seen" and not script.is_file():
                continue
            status = self.status[name] = {}
            if not script.is_file():
                status["status"] = "missing"
                continue
            try:
                require(self.build and set(self.before) == set(INPUTS))
                trusted = sources(script, cache)
                with tempfile.TemporaryDirectory(prefix="vrfview-review-") as work:
                    path = Path(work) / ("view" if name == "ultimate_balance" else "view.json")
                    flags = (
                        ("--export-dir", self.root, "--out-dir", path)
                        if name == "ultimate_balance"
                        else ("--export", self.root, "--out", path)
                    )
                    command = [sys.executable, "-B", script, *flags]
                    if name in APIS:
                        # Typed producers have no output CLI. Isolate their module paths and project
                        # only the numeric witnesses needed for independent lifetime checks.
                        adapter = Path(__file__).resolve().with_name("review_adapter.py")
                        root = self.root
                        if name in ("combat_evidence", "last_seen", "projectile_contacts"):
                            root = _main_only(root, work, self.before)
                        command = [sys.executable, "-I", "-B", adapter, name, self.tools, root, path]
                    proc = subprocess.run(
                        command,
                        cwd=work,
                        env=env,
                        check=False,
                        stdin=subprocess.DEVNULL,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                    )
                    if proc.returncode:
                        status["status"] = "rejected"
                        continue
                    require(sources(script, cache) == trusted and not path.is_symlink())
                    if name in APIS:
                        data, count = _typed(path, name)
                    elif name == "wall_paths":
                        data, count = _walls(path)
                    elif name == "match_observations":
                        data, count = _match(path, self.before, trusted)
                    else:
                        data, count = _balance(path, self.build, self.before, trusted)
                    self.data[name] = data
                    status.update(status="ok", rows=count)
            except FAILURES:
                status["status"] = "invalid"
        try:
            require(self.before and inputs(self.root) == self.before)
        except FAILURES:
            for name in self.data:
                if name in self.status and name != "spike_interactions":
                    self.status[name] = {"status": "invalid"}
            return {"clock_invalid": True}
        return self.data
