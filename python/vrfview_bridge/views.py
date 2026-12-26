"""Optional high-fidelity vrfkit views. Read only explicit, trusted tools."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

import pyarrow.parquet as pq

from .source import counters

# Each report is produced in isolation and removed before the next one starts.
REPORTS = {
    "rounds": None,
    "spike_carrier": None,
    "spike_interactions": None,
    "active_effects": None,
    "armor": "ownership",
    "damage_events": None,
    "firing": "shots",
    "blinds": "entries",
    "ground_volumes": "items",
    "cellular_patches": "grids",
}


def collect(root: Path, tools: Path | None, provenance: dict) -> dict:
    if tools is None:
        provenance["notes"].append(
            "Direct Parquet projection. Pass --tools for validated blinds, "
            "cell geometry, moving effects, spike attempts and firing reports."
        )
        return {}
    views = {}
    # Limit thread pools and keep caches out of the tools checkout.
    env = dict(
        os.environ,
        OPENBLAS_NUM_THREADS="1",
        OMP_NUM_THREADS="2",
        MKL_NUM_THREADS="1",
        ARROW_NUM_THREADS="2",
        PYTHONDONTWRITEBYTECODE="1",
    )
    for name, report in REPORTS.items():
        status = provenance["extractors"][name] = {}
        script = tools / f"extract_{name}.py"
        if not script.is_file():
            status["status"] = "missing"
            continue
        if (
            name in ("ground_volumes", "cellular_patches", "armor")
            and not (root / "checkpoint_fields.parquet").is_file()
        ):
            status["status"] = "requires checkpoints"
            continue
        with tempfile.TemporaryDirectory(prefix="vrfview-view-") as work:
            destination = Path(work) / ("view" if report else "view.parquet")
            flags = (
                ["--export-dir", root, "--out-dir", destination]
                if report
                else ["--export", root, "--out", destination]
            )
            tracks = Path(work) / "tracks.parquet"
            if name == "active_effects":
                flags.extend(("--tracks", tracks))
            if name == "spike_interactions":
                destination = Path(work) / "view.json"
                flags[-1] = destination
            result = subprocess.run(
                [sys.executable, "-B", script.resolve(), *flags],
                env=env,
                cwd=work,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            )
            status["exit"] = result.returncode
            receipt = destination / "receipt.json"
            if receipt.exists():
                data = json.loads(receipt.read_bytes())
                status["counts"] = counters(data.get("counts", {}))
                status["rejections"] = counters(data.get("rejection_reasons", {}))
            if result.returncode:
                status["status"] = "rejected"
                continue
            if name == "spike_interactions":
                data = json.loads(destination.read_bytes())
                if data.get("schema_version") != 1:
                    status["status"] = "unsupported"
                    continue
                status["counts"] = counters(data.get("counts", {}))
                views[name] = _attempts(data)
            elif name == "armor":
                views[name] = _armor(destination)
            elif report:
                with (destination / f"{report}.ndjson").open(encoding="utf-8") as handle:
                    views[name] = [_project(name, json.loads(line)) for line in handle]
            else:
                with pq.ParquetFile(destination) as table:
                    columns = [c for c in table.schema_arrow.names if "subject" not in c]
                    views[name] = table.read(columns=columns, use_threads=False).to_pylist()
                if name == "active_effects" and tracks.is_file():
                    with pq.ParquetFile(tracks) as table:
                        views["actor_tracks"] = table.read(
                            columns=["actor_net_guid", "time_ms", "source", "x", "y", "z"],
                            use_threads=False,
                        ).to_pylist()
                    status["motionRows"] = len(views["actor_tracks"])
            status.update(status="ok", rows=len(views[name]))
    if any(v["status"] != "ok" for v in provenance["extractors"].values()):
        provenance["notes"].append("Some extractor views are unavailable. See extractor status for details.")
    return views


def _attempts(data):
    attempts = []
    keys = ("start_time_ms", "end_time_ms", "outcome", "planter_net_guid", "defuser_net_guid")
    for kind in ("plant", "defuse"):
        for row in data[kind + "_attempts"]:
            attempts.append({"kind": kind, **{key: row.get(key) for key in keys}})
    return attempts


def _armor(folder):
    # Join main-stream writes in physical order, independently of checkpoint evidence.
    entries = []
    with (folder / "ownership.ndjson").open(encoding="utf-8") as rows:
        for line in rows:
            row = json.loads(line)
            entries.append(
                {
                    key: row[key]
                    for key in (
                        "physical_row_ordinal",
                        "section_net_guid",
                        "character_net_guid",
                        "item_class",
                        "time_ms",
                    )
                }
            )
    with (folder / "observations.ndjson").open(encoding="utf-8") as rows:
        for line in rows:
            row = json.loads(line)
            event = row.get("event") or {}
            if (
                row.get("population") == "fields"
                and row.get("status") == "decoded"
                and event.get("kind") == "set_life"
                and row.get("parameters")
            ):
                entries.append(
                    {
                        "physical_row_ordinal": row["physical_row_ordinal"],
                        "time_ms": row["parameters"][0]["time_ms"],
                        "section_net_guid": event["section_net_guid"],
                        "life": event.get("value"),
                    }
                )
    return sorted(entries, key=lambda r: r["physical_row_ordinal"])


def _project(name, row):
    # Keep neither raw evidence nor account metadata, even in intermediate collections.
    keys = {
        "firing": ("firing", "position"),
        "blinds": ("status", "end", "invalidated_at"),
        "ground_volumes": ("population", "hull", "fields", "item_id", "object_net_guid"),
        "cellular_patches": ("status", "population", "event"),
    }
    result = {k: row.get(k) for k in ("time_ms", "actor_net_guid", *keys[name])}
    if name == "blinds":
        source = row.get("source") or {}
        result["instigator"] = source.get("instigator_net_guid")
        slot = (source.get("inventory") or {}).get("slot")
        result["slot"] = slot if slot in (3, 4, 5, 9) else None
    return result
