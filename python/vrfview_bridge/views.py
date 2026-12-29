from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import NamedTuple

import pyarrow as pa
import pyarrow.parquet as pq

from .combat import read_engagements
from .firearms import firearm_states
from .observations import fragment_key
from .source import counters, finite, timestamp
from .targeting import readings


class Report(NamedTuple):
    member: str = ""
    required: str = ""
    optional: str = ""
    clock: str | None = "time_ms"
    checkpoints: bool = False
    versions: tuple[int, ...] = ()
    metrics: tuple[str, ...] = ()


REPORTS = {
    "rounds": Report(
        required="round_number winning_team result attacker_team buy_end_ms post_round_ms plant_ms "
        "plant_site planter_guid defuser_guid plant_x plant_y plant_z",
        optional="reset_ms start_ms score_award has_played_result winning_role",
        clock=None,
    ),
    "engagements": Report(
        "rounds", clock=None, metrics=("rounds", "contacts", "enemy_kills", "assist_entries", "rejections")
    ),
    "ability_resources": Report("casts", metrics=("cast_rows", "casts", "owners", "resources", "cooldowns")),
    "map_targeting": Report(
        versions=(1, 2), metrics=("cursor rows", "single click rows", "multi click child rows")
    ),
    "lives": Report("calls", metrics=("call_rows", "calls", "events", "resets", "revivals", "self_revivals")),
    "spike_carrier": Report(
        required="carrier_pawn_guid holder_kind owner_net_guid from_ms to_ms",
        optional="bomb_net_guid",
        clock="from_ms",
    ),
    "spike_interactions": Report(
        clock=None,
        versions=(1,),
        metrics=("attempts", "plant RPC calls", "defuse RPC calls", "plant site sources disagree"),
    ),
    "active_effects": Report(
        required="effect_type actor_kind actor_net_guid open_ms close_ms spawn_x spawn_y spawn_z",
        optional="class_path",
        clock="open_ms",
    ),
    "armor": Report(
        "ownership", checkpoints=True, metrics=("armor_elements", "changes", "pool_steps", "snapshot_rows")
    ),
    "damage_events": Report(
        required="time_ms victim_actor_net_guid damager_player_state weapon_name damage_dealt killed bone "
        "wallbang impact_x impact_y impact_z",
        optional="damage_taken damage_type_name weapon_class_path kill_credit_player_state regional_damage is_zoomed",
    ),
    "firing": Report(
        "shots", metrics=("shots", "damage_rows", "multiple_hits", "ammo_reported", "ammo_agrees")
    ),
    "blinds": Report("entries", metrics=("entries", "ally", "enemy", "self", "cast_rows", "effect_rows")),
    "patch_geometry": Report(
        "components",
        checkpoints=True,
        versions=(1,),
        metrics=("components", "components_with_cells", "network_items", "cell_writes"),
    ),
    "ground_volumes": Report(
        "items", checkpoints=True, metrics=("rows", "entries", "hulls", "items_complete", "items_partial")
    ),
    "cellular_patches": Report(
        "grids", checkpoints=True, metrics=("grids", "valid_grids", "nodes", "rejected_rows")
    ),
}
TRACKS = Report(required="actor_net_guid time_ms source x y z", optional="packet_id class_name")


def collect(root: Path, tools: Path | None, provenance: dict, *, review=False) -> dict:
    if tools is None:
        provenance["notes"].append(
            "Direct Parquet projection. Pass --tools for validated blinds, "
            "cell geometry, map targeting, engagements and firing reports."
        )
        return {}
    views = {}
    extra = None
    if review:
        from .review_receipts import ReviewReports

        extra = ReviewReports(root, tools, provenance)
    env = dict(
        os.environ,
        OPENBLAS_NUM_THREADS="1",
        OMP_NUM_THREADS="1",
        MKL_NUM_THREADS="1",
        ARROW_NUM_THREADS="1",
        PYTHONDONTWRITEBYTECODE="1",
    )
    checkpoints = (root / "checkpoint_fields.parquet").is_file()
    for name, report in REPORTS.items():
        if name in views:
            continue
        status = provenance["extractors"][name] = {}
        script = tools / f"extract_{name}.py"
        if not script.is_file():
            status["status"] = "missing"
            continue
        if report.checkpoints and not checkpoints:
            status["status"] = "requires checkpoints"
            continue
        with tempfile.TemporaryDirectory(prefix="vrfview-view-") as work:
            if report.member:
                destination = Path(work) / "view"
                flags = ["--export-dir", root, "--out-dir", destination]
            else:
                destination = Path(work) / ("view.parquet" if report.required else "view.json")
                flags = ["--export", root, "--out", destination]
            tracks = Path(work) / "tracks.parquet"
            if name == "active_effects":
                flags.extend(("--tracks", tracks))
            if name == "map_targeting" and checkpoints:
                flags.append("--recover-unresolved")
            try:
                result = subprocess.run(
                    [sys.executable, "-B", script.resolve(), *flags],
                    env=env,
                    cwd=work,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    check=False,
                )
                status["exit"] = result.returncode
                if result.returncode:
                    status["status"] = "rejected"
                    continue
                views.update(_read(name, destination, tracks, status))
                if extra and status.get("status") == "ok":
                    if name == "spike_interactions":
                        extra.spike(destination)
                    elif name == "rounds":
                        # Only the opt-in projection needs result indices and side-switch clocks.
                        extended = report._replace(
                            optional=report.optional + " result_index side_switch_ms defuse_ms explode_ms"
                        )
                        extra.data["rounds"] = _parquet(extended, destination)
                # The geometry tool already ran the ground reader on this export.
                if name == "patch_geometry" and (destination / "ground").is_dir():
                    status = provenance["extractors"]["ground_volumes"] = {}
                    views.update(_read("ground_volumes", destination / "ground", tracks, status))
            except (
                OSError,
                ValueError,
                KeyError,
                TypeError,
                AttributeError,
                IndexError,
                OverflowError,
                RecursionError,
                pa.ArrowException,
            ):
                status["status"] = "invalid"
    if extra:
        views["review_inputs"] = extra.run(env)
    if any(v["status"] != "ok" for v in provenance["extractors"].values()):
        provenance["notes"].append("Some extractor views are unavailable. See extractor status for details.")
    return views


def _parquet(report, path):
    with pq.ParquetFile(path, pre_buffer=False) as table:
        columns = report.required.split()
        if not set(columns) <= set(table.schema_arrow.names):
            raise ValueError("Missing view columns")
        columns.extend(c for c in report.optional.split() if c in table.schema_arrow.names)
        return [
            row
            for batch in table.iter_batches(columns=columns, use_threads=False)
            for row in batch.to_pylist()
        ]


def _check_view(name, row):
    clock = REPORTS[name].clock if name in REPORTS else "time_ms"
    if clock is None:
        return
    if not timestamp(row[clock]):
        raise ValueError("Invalid view time")
    if name == "ability_resources" and not all(timestamp(row[k]) for k in ("round", "slot", "phase")):
        raise ValueError("Invalid cast identity")
    end = (
        row.get("to_ms")
        if name == "spike_carrier"
        else ((row.get("end") or {}).get("time_ms") if name == "blinds" else None)
    )
    if end is not None and (not timestamp(end) or end < row[clock]):
        raise ValueError("Invalid interval")
    if name == "active_effects" and row.get("close_ms") is not None and not timestamp(row["close_ms"]):
        raise ValueError("Invalid close")
    if name == "firing":
        f = row["firing"]
        if not isinstance(f, dict) or not {"character_net_guid", "weapon_class"} <= f.keys():
            raise ValueError("Invalid firing report")
        if f.get("attack_vectors") is not None and not isinstance(f["attack_vectors"], list):
            raise ValueError("Invalid firing vectors")
    if (
        name == "ground_volumes"
        and row["population"] == "fields"
        and (not isinstance(row["fields"], dict) or not isinstance(row["hull"] or {}, dict))
    ):
        raise ValueError("Invalid volume report")
    if name == "cellular_patches" and row["status"] == "decoded" and row["event"]:
        grid = row["event"]
        if grid["patch_is_valid"] and not all(
            isinstance(node, dict) and "status" in node for node in grid["nodes"]
        ):
            raise ValueError("Invalid patch report")


def _read(name, destination, tracks, status):
    report = REPORTS[name]
    receipt = destination / "receipt.json" if report.member else destination
    data = {}
    if not report.required and receipt.is_file():
        data = json.loads(receipt.read_bytes())
        status["counts"] = counters(data.get("counts"), report.metrics)
    if report.versions and (
        not timestamp(data.get("schema_version")) or data["schema_version"] not in report.versions
    ):
        status["status"] = "unsupported"
        return {}
    result = {}
    if not report.required and not report.member:
        result[name] = _attempts(data) if name == "spike_interactions" else list(readings(data))
    elif name == "patch_geometry":
        if data.get("rejection_reasons") or data.get("ground_rejection_reasons"):
            status["status"] = "rejected"
            return {}
        result[name] = list(_patch_radii(destination / "components.ndjson"))
        fragments = destination / "fragments.ndjson"
        if fragments.is_file():
            result["checked_fragments"] = list(_fragments(fragments))
    elif name == "armor":
        result[name] = _armor(destination)
    elif name == "engagements":
        counts = status.get("counts", {})
        if counts.get("analysis_withheld") or counts.get("rejected"):
            status["status"] = "rejected"
            return {}
        result[name] = list(read_engagements(destination))
    elif report.member:
        with (destination / f"{report.member}.ndjson").open(encoding="utf-8") as handle:
            result[name] = [_project(name, json.loads(line)) for line in handle]
        if name == "firing" and (destination / "history.ndjson").is_file():
            result["firearms"] = list(firearm_states(destination / "history.ndjson"))
            status["equipmentRows"] = len(result["firearms"])
    else:
        result[name] = _parquet(report, destination)
        if name == "active_effects" and tracks.is_file():
            result["actor_tracks"] = _parquet(TRACKS, tracks)
            status["motionRows"] = len(result["actor_tracks"])
    for view, records in result.items():
        for row in records:
            _check_view(view, row)
    status.update(status="ok", rows=len(result[name]))
    return result


def _fragments(path):
    with path.open(encoding="utf-8") as rows:
        for line in rows:
            row = json.loads(line)
            yield {
                "time_ms": row["time_ms"],
                "key": fragment_key(row),
                "status": row["status"],
                "retired": (row.get("pair") or {}).get("role") == "status_3",
            }


def _patch_radii(path):
    with path.open(encoding="utf-8") as rows:
        for line in rows:
            row = json.loads(line)
            if row["status"] != "decoded" or row.get("child_matches_shape") is False:
                continue
            opening = row["open"]
            scale = row["prefix"].get("RelativeScale3D")
            if not scale:
                continue
            xyz = scale["value"]
            if (
                opening["event"] == "open"
                and opening["actor_net_guid"] == row["patch_net_guid"]
                and opening["class_path"] == row["patch_class"]
                and opening["time_ms"] == scale["time_ms"]
                and isinstance(xyz, list)
                and len(xyz) == 3
                and all(finite(v) for v in xyz)
                and 0 <= xyz[0] == xyz[1] == xyz[2]
            ):
                final = (row.get("final") or {}).get("value")
                writes = (row.get("history") or {}).get("cell_writes")
                yield {
                    "time_ms": opening["time_ms"],
                    "actor_net_guid": row["patch_net_guid"],
                    "class_path": row["patch_class"],
                    "object_net_guid": row["component_net_guid"],
                    "radius": xyz[0],
                    "empty": xyz[0] == 0 and finite(final) and finite(writes) and final == writes == 0,
                }


def _attempts(data):
    attempts = []
    keys = (
        "start_time_ms",
        "start_packet_id",
        "bomb_net_guid",
        "end_time_ms",
        "outcome",
        "planter_net_guid",
        "defuser_net_guid",
        "section_at_start",
    )
    for kind in ("plant", "defuse"):
        for row in data[kind + "_attempts"]:
            attempts.append({"kind": kind, **{key: row.get(key) for key in keys}})
    return attempts


def _armor(folder):
    entries = []
    sections = {}
    with (folder / "ownership.ndjson").open(encoding="utf-8") as rows:
        for line in rows:
            row = json.loads(line)
            opening = row.get("actor_open_ordinal")
            if opening is not None:
                section = row["section_net_guid"]
                if sections.setdefault(opening, section) != section:
                    sections[opening] = None
            keys = ("physical_row_ordinal", "section_net_guid", "character_net_guid", "item_class", "time_ms")
            entries.append(
                {
                    "item_net_guid": row.get("item_net_guid"),
                    "packet_id": row.get("packet_id"),
                    **{key: row[key] for key in keys},
                }
            )
    with (folder / "observations.ndjson").open(encoding="utf-8") as rows:
        for line in rows:
            row = json.loads(line)
            event = row.get("event") or {}
            if (
                row.get("population") == "fields"
                and row.get("status") == "decoded"
                and event.get("kind") in ("set_life", "pool")
                and row.get("parameters")
            ):
                pool = event["kind"] == "pool"
                # Pool observations identify the actor opening, not the life section.
                section = sections.get(event.get("actor_open_ordinal")) if pool else event["section_net_guid"]
                entries.append(
                    {
                        "physical_row_ordinal": row["physical_row_ordinal"],
                        "time_ms": row["parameters"][0]["time_ms"],
                        "packet_id": row["parameters"][0].get("packet_id"),
                        "item_net_guid": row["parameters"][0].get("actor_net_guid"),
                        "section_net_guid": section,
                        "pool" if pool else "life": event.get("value"),
                    }
                )
    return sorted(entries, key=lambda r: r["physical_row_ordinal"])


def _project(name, row):
    if name == "ability_resources":
        values = row["values"]
        return {
            "time_ms": row["first_seen_ms"],
            "state": row["source_player_state_net_guid"],
            "body": row["source_character_net_guid"],
            "round": values["round"],
            "slot": values["slot"],
            "phase": row["first_round_phase"],
            "clock": values["cast_time"],
            "location": values["cast_location"],
        }
    if name == "lives":
        if row["status"] != "decoded":
            raise ValueError("Unverified life observation")
        event = {
            "time_ms": row["time_ms"],
            "function": row["function"],
            "body": row["target"]["character_net_guid"],
            "state": row["target"]["player_state_net_guid"],
            "caster": (row.get("caster") or {}).get("player_state_net_guid"),
        }
        if row["function"] == "MulticastResetForRespawn":
            event["packet"] = row.get("packet_id")
            if (row.get("movement") or {}).get("following"):
                event.update(at=row.get("translation"), yaw=row.get("yaw_degrees"))
        if row["function"].startswith("MulticastReceivePlayerTemporaryDeathEvent"):
            event["instant"] = row.get("recovers_instantly")
        return event
    keys = {
        "firing": ("firing", "position"),
        "blinds": ("status", "end", "invalidated_at"),
        "ground_volumes": (
            "population",
            "hull",
            "fields",
            "item_id",
            "object_net_guid",
            "status_name",
            "physical_row_ordinal",
            "entry_index",
            "item_index",
        ),
        "cellular_patches": ("status", "population", "event", "object_net_guid"),
    }
    result = {k: row.get(k) for k in ("time_ms", "actor_net_guid", *keys[name])}
    if name == "blinds":
        source = row.get("source") or {}
        result["instigator"] = source.get("instigator_net_guid")
        result["duration"] = (row.get("values") or {}).get("InitialDuration")
        result["position"] = (row.get("effects") or {}).get("location")
        participants = row.get("participants") or {}
        for role in ("caster", "target"):
            participant = participants.get(role) or {}
            if participant.get("controlled_pawn") is not None:
                result[role] = None
            elif role in participants:
                result[role] = (participant.get("body") or {}).get("character_net_guid")
        slot = (source.get("inventory") or {}).get("slot")
        result["slot"] = slot if slot in (3, 4, 5, 9) else None
    return result
