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
            "cell geometry, carrier intervals and firing reports."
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
            name in ("ground_volumes", "cellular_patches")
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
            if report:
                with (destination / f"{report}.ndjson").open(encoding="utf-8") as handle:
                    views[name] = [_project(name, json.loads(line)) for line in handle]
            else:
                with pq.ParquetFile(destination) as table:
                    columns = [c for c in table.schema_arrow.names if "subject" not in c]
                    views[name] = table.read(columns=columns, use_threads=False).to_pylist()
            status.update(status="ok", rows=len(views[name]))
    if any(v["status"] != "ok" for v in provenance["extractors"].values()):
        provenance["notes"].append("Some extractor views are unavailable. See extractor status for details.")
    return views


def _project(name, row):
    # Keep neither raw evidence nor account metadata, even in intermediate collections.
    keys = {
        "firing": ("firing", "position"),
        "blinds": ("status", "end", "invalidated_at"),
        "ground_volumes": ("population", "hull", "fields", "item_id", "object_net_guid"),
        "cellular_patches": ("status", "population", "event"),
    }
    return {k: row.get(k) for k in ("time_ms", "actor_net_guid", *keys[name])}
